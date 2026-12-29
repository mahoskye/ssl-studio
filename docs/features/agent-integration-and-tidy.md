# Feature: Agent Integration & Tidy

- **Status:** `Active`
- **Area:** `src/bun/{agent,agentRuntime,agentThreads,tools,frames}.ts`, `src/bun/backend.ts` (`agent*`, `syncAgentConfig`), `src/shared/{agentModels,menuBar,sslStarterPack,statusBar,workContext}.ts`, `src/view/agent/{Agent.tsx,logic.ts,markdown.ts,store.ts,tidy.ts}`, `src/view/editor/Review.tsx`, `src/view/{commands,state,StatusBar,style.css}.*`
- **Last Verified:** `2026-12-14`
- **Related Docs:** [AGENT-INTEGRATION.md](../AGENT-INTEGRATION.md), [ARCHITECTURE.md](../ARCHITECTURE.md), [UI-DESIGN.md](../UI-DESIGN.md), [opencode-api.md](../spikes/opencode-api.md), [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0003](../adr/0003-the-language-server-owns-ssl.md), [ADR 0004](../adr/0004-opencode-through-its-service-api.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0013](../adr/0013-the-agent-is-told-the-work-a-question-is-for.md), [ADR 0026](../adr/0026-schema-is-kept-by-kind-and-prompts-are-kept.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0031](../adr/0031-manual-catalog-reconciliation.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md), [ADR 0053](../adr/0053-settings-editor-and-agent-customizations.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [ADR 0057](../adr/0057-opencode-blended-customizations-and-hybrid-agent-runtime.md), [ADR 0058](../adr/0058-ssl-starter-pack-profile-aware-prompts-and-lsp-feedback-loop.md), [ADR 0059](../adr/0059-lsp-code-actions-document-highlight-selection-range-and-rule-sync.md), [Settings, Themes & Customizations](settings-themes-and-customizations.md), [Planning Mode & Flowcharts](planning-mode-and-flowcharts.md), [Multi-Root Workspaces](multi-root-workspaces.md), [Local History & Snapshots](local-history-and-snapshots.md), [Source Control & Review](source-control-and-review.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers need AI assistance directly inside SSL Studio to explain legacy scripts, audit changes against tickets/specs/decisions, generate test cases, reconcile catalogs, and run the six-step `ssl-tidy-*` cleanup workflow — without letting an autonomous agent execute shell commands, access the web, read secrets/outside-workspace files, silently overwrite code, or incur surprise charges on paid model providers (ADRs 0002, 0004, 0009, 0013, 0052, 0053, 0056). **Agent Integration & Tidy** drives `opencode` through its HTTP/SSE service API behind a pluggable `AgentRuntime` seam, persists per-workspace threads in SQLite, injects curated context deterministically into prompts, and routes every code or note mutation through `ReviewView`.

**In scope:**
- Backend opencode adapter (`src/bun/agent.ts`), pluggable runtime seam (`src/bun/agentRuntime.ts`), tool discovery & version range (`src/bun/tools.ts`), shared `Content-Length` base protocol framing (`src/bun/frames.ts`), and `backend.ts` `agent*` / `syncAgentConfig` wiring.
- Per-workspace SQLite conversation persistence (`src/bun/agentThreads.ts`) with corrupt-DB quarantine, `Save Workspace As…` migration, and legacy `localStorage` migration (`src/view/agent/store.ts`).
- Shared local-vs-paid model classification (`src/shared/agentModels.ts`) and pure Agent panel logic, unified diff applier, and context budgeting (`src/view/agent/logic.ts`).
- Interactive Agent panel (`src/view/agent/Agent.tsx`), strict reply Markdown rendering & link following (`src/view/agent/markdown.ts`), and the six-step `ssl-tidy-*` checklist and LSP/TextMate verification flow (`src/view/agent/tidy.ts`).
- Agent commands (`Ask the agent…`, without a default key, `Tidy file with the agent`, `Agent: Attach active file to Agent`) and StatusBar Agent indicator (`agentIndicator`).

**Non-goals (explicitly out of scope):**
- Running live paid model providers in automated tests or unconfirmed interactive sessions (`AGENTS.md`); automated tests use recorded fake HTTP/SSE servers (`test/fake-opencode.ts`).
- Owning Settings editor UI (`AgentSettingsSection`), Agent Customizations Hub CRUD (`CustomizationsView`), or workspace MCP trust fingerprinting (cross-linked to [Settings, Themes & Customizations](settings-themes-and-customizations.md)).
- Owning Planning Mode Stage 2–5 automation (`Refine`, `Write plan doc`, `Build`, `Write tests`) or flowchart triggers (cross-linked to [Planning Mode & Flowcharts](planning-mode-and-flowcharts.md)).
- Owning `ReviewView` diff rendering, `reviewFlow`, or local history SQLite snapshots (cross-linked to [Source Control & Review](source-control-and-review.md) and [Local History & Snapshots](local-history-and-snapshots.md)).
- Parsing, tokenizing, or formatting SSL in SSL Studio; `starlims-lsp` owns all SSL diagnostics, symbols, references, and formatting (ADR 0003).

---

## 2. Current Behavior

Observable, testable requirements backed by ADRs `0002`, `0004`, `0009`, `0013`, `0026`, `0052`, `0053`, `0056`, [AGENT-INTEGRATION.md](../AGENT-INTEGRATION.md), [ARCHITECTURE.md](../ARCHITECTURE.md), [UI-DESIGN.md](../UI-DESIGN.md), existing tests, and confirmed product decisions (`Q1`–`Q5`, `I1`–`I6`).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Opencode lifecycle | Start / Stop / ask | Spawns `serve --stdio`, attaches service/URL; accepts any version; reloads & syncs UI. |
| `REQ-02` | Session sandbox | Create session/turn | Sets model/variant & deny rules; opt-in read-only/interactive profiles show approval cards. |
| `REQ-03` | Model & billing | Pick model / ask | Lists local models first; confirms paid models (`$`); supports reasoning variants & persona hints. |
| `REQ-04` | Streaming chat | Send / `agent-ask` | Streams text & collapsible reasoning deltas, tool notes, tokens/cost/cut-off & early Stop. |
| `REQ-05` | Sessions & breaks | New / switch / stop | Keeps `chatSession`; drops on New/model/variant/persona/stop/guard/timeout; draws `SESSION_BREAK`. |
| `REQ-06` | Ticket & context | Select ticket/send | Attaches ADR 0013 work, rules, diags & selection or procedure at caret, named; 18K budget (0067). |
| `REQ-07` | Context chips | Menu / `×` | Shows what goes along; the `Context` menu adds tables, documents, diff, skills & persona. |
| `REQ-08` | Prompts & starters | Click / type `/` | Starters fill the box; `/command` is written by name and carried out when sent. |
| `REQ-09` | Panel handoffs | Plan / Review cmd | `openAgentWithDraft` asks before it overwrites a draft; `attachFile` spans roots. |
| `REQ-10` | Safe reply HTML | Render reply/click | Renders Markdown w/ strict DOMPurify allowlist, `.task-box`, wikilinks, tickets & multi-root refs. |
| `REQ-11` | Review diff/patch | `Review change` | Places each block itself, creates a new file, lists problems by line, fixes with edits. |
| `REQ-12` | Capture & export | `Save as…` / Export | Captures replies & exports Q&A; disables Primary-write actions on RO Primary (`Q4`, `B6`). |
| `REQ-13` | SQLite threads | Open / History btn | Persists per-workspace SQLite threads w/ lazy load, Pin, Delete, Clear, migration (`Q1`) & recovery. |
| `REQ-14` | Tidy 6-step flow | `This file` / cmd | Runs 6 `ssl-tidy-*` steps (native or starter fallback) w/ baseline LSP & `design/<rel>.tidy.md`. |
| `REQ-15` | Tidy callers/ctx | Run step 1 / 2..6 | Step 1 collects multi-root LSP/search callers (`callersSaid`) & script ticket; 2..6 need note. |
| `REQ-16` | Tidy checks/apply | Step 2..5 reply | Picks full SSL block or `UNCHANGED`; runs LSP/TextMate checks (`null` if silent); undoable Review. |
| `REQ-17` | Tidy note review | Note / report reply | Reviews note diffs w/ `sameNote` concurrency guard; skips identical notes & respects dirty tabs. |
| `REQ-18` | Automation lane | Tidy / Plan turns | `channel: "automation"` isolates background turns from chat transcript & logs to Output → Agent. |
| `REQ-19` | Multi-root & RO | 2+ roots / RO lock | Spans all roots for attach, links, callers & notes; fail-closed RO on Tidy & Primary doc writes. |
| `REQ-20` | Tool/frame helper | Tool probe / IPC | Resolves `opencode` (Windows `.cmd` shim, env override) & shared `Content-Length` framing. |
| `REQ-21` | Editor tools | Chat asks a change | Works in the open files, saved as made; looks SSL up; Keep / Undo per file (0076, 0078, 0088). |

**Behavioral details:**
- For `REQ-01`, by default `Agent` spawns a private `opencode serve --stdio --port 0` child with a fresh random `OPENCODE_PASSWORD` (stripping `OPENCODE_SERVER_PASSWORD`, `OPENCODE_CONFIG_CONTENT`, and `OPENCODE_PASSWORD` case-insensitively from child env; `C3-09`), reads the first JSON stdout line `{"url": ...}` (loopback only), authenticates via HTTP Basic (`opencode:<password>`), verifies live `GET /api/info` (bounded `64 KiB`) accepting any reported opencode version (ADR 0062), and opens `GET /api/event` SSE (`redirect: "manual"` refusing 3xx/401/403 non-retryably before reporting `ready`; `C3-06`). When User `agentUseBackgroundService` is opted in (and `agentServerUrl` is empty), `Agent` reads the local opencode background service state file under `$XDG_STATE_HOME/opencode/` at run time only (bounded `64 KiB`, loopback-only URL, password redacted and never persisted) and attaches to the local background daemon; when User `agentServerUrl` is configured, it connects directly (requiring `https:` and non-blank `OPENCODE_SERVER_PASSWORD` for non-loopback hosts, never echoing credentials in URL errors; `C3-09`). `Agent` exposes `serverMode` (`"private" | "service" | "remote"`), `serviceStatus()`, `reload()` (`POST /api/location/reload`), `agents()` (`GET /api/agent`), `commands()` (`GET /api/command`), and location-aware `models()` / `skills()` warming (`?location[directory]=<root>`, settling staged provider loading and refreshing live on `model.updated` / `provider.updated` SSE events). `Agent.api()` bounds HTTP responses (`16 MiB` JSON / `64 KiB` errors & `/api/info`; `C3-03`). `resume()` syncs running state on page reload or second window, `configure()` / explicit `stop()` clears a stale `"failed"` state back to `"off"` (`B12`), `backend.dispose()` / `agent.dispose()` clears `base`/`auth`, aborts `skills()` polling immediately (`C3-07`), blocks post-dispose `"agent"` emissions and orphan subprocess spawns raced with `syncAgentConfig()` (`C2-03`), and `closeStdinQuietly()` absorbs sync and async `EPIPE`/`BrokenPipe` stdin rejections during process teardown (`C2-06`).
- For `REQ-02`, automation turns (`channel: "automation"`, Tidy, Planning Mode) and default `"sandbox"` chat sessions start from nothing: `permissions` is one rule that denies every tool, so a tool a later opencode brings is closed as well (2.6.7 had `automation_create`, `generate_image` and `opencode_session_create`, which a list of 16 names left open). When at least one trusted, enabled MCP server opts into `allowTools: true`, its tools go by names only opencode knows, so everything else is denied by name instead (`DENY_BESIDE_SERVERS`), with strict `opencode v2` `mcp.servers` schema and prototype-key stripping (`C3-08`, ADR 0057, ADR 0073). Opt-in per-agent execution profiles (`"read-only"` or `"interactive"`, interactive chat only) allow workspace read/search tools and surface `permission.asked` and `form.created` events as inline approval cards (`replyPermission` refuses `"always"` for `shell`, `replyForm`, `cancelForm`), while non-interactive/automation sessions and session teardown auto-reject/cancel pending approvals. `guard()` interrupts any turn whose direct tool name (`data.tool`/`toolName`/`name`), code input, or tool progress names `UNGUARDED_TOOLS` (`worktree_create`, `session_move`; `C3-04`) or exceeds `toolLimit`.
- For `REQ-03`, `groupModels()` sorts local models (`LOCAL_PROVIDERS` or User `agentOwnModels`) under `"On this machine"` ahead of per-provider paid groups (`"<provider>: may cost money"`). Choosing a non-local or unlisted model calls `decideModel()` (`Use it` with `danger`, `It runs on my own machine`, or Cancel); declining leaves the active model untouched. When the active model advertises reasoning `variants` (e.g. `"off"`, `"low"`, `"high"`), a compact Reasoning `<select>` saves User `agentReasoningVariant` (`chooseReasoningVariant()`) and resets `chatSession`. Selecting a Custom Agent persona with a `model` hint auto-switches only if confirmed local; non-local hints render a one-click `"Use <model>…"` chip routed through `chooseModel()` (never auto-billing). On the backend, `verifyModelAllowed()` re-checks both new and kept sessions so unconfirmed paid models can never execute. In shared multi-tab sessions, sibling `settingsChanged` events reset `chatSession` on `agentModel`/server/variant changes and refresh `agent.models` on `agentOwnModels` updates, while a kept session rejected by `verifyModelAllowed` clears `chatSession` cleanly so chat never wedges (`C3-05`). Before opencode starts, `AgentPanel` checks `isLocalModelRef(state.settings.agentModel, state.settings.agentOwnModels)` to show the paid-model warning immediately (`B8`), and single-step Tidy relies on this prior confirmation + visible warning without prompting on every step click (`Q2`).
- For `REQ-04` and `REQ-05`, `composerSend()` trims drafts; sent while a reply is on its way, a question waits over the box and goes when that turn ends, or the last one of a job of several (`inOneJob()`: a build, a tidy step, a mend), about the file and the place it was written at, and is put back with `NOT_SENT` if the turn was stopped or failed (ADR 0094); composer shortcut labels format dynamically via `displayKeyForPlatform("ctrl+enter", isMacPlatform())` (`Cmd+Enter` on macOS, `Ctrl+Enter` elsewhere; `C3-14`), and composer `Ctrl/Cmd+Enter`, slash-command navigation, and inline reply tag keyboard handlers ignore active IME composition (`isComposing` / `keyCode === 229`; `C2-08`, ADR 0034). `ask()` streams both `session.text.delta` and `session.reasoning.delta` (rendered inside a collapsible `<details class="agent-reasoning">` disclosure, with non-streamed `reply.reasoning` fallback), supports `Turns.stop()` from the instant a prompt is sent, safely formats missing/undefined `session.tool.called` inputs (`B3`), and routes assistant `m.error` values through null-prototype `failureText()` (`<=400` chars scalar; `C3-01`, `C3-08`). `ask()` appends token/cost notes and `cutNote(looksCut(...))` context-truncation warnings. `dropChatSession()` closes the backend session (`closeSession`), clears pending interactive approval cards, and appends `SESSION_BREAK` whenever prior agent replies exist since the last break. Composer `Clear` confirms via `choose()` and clears the view back to starters while keeping the saved thread intact in SQLite History (`Q4`). Following `Q5`, ordinary transient/provider failures and user-interrupted turns keep `chatSession` (without committing `prepared.slices` hashes so unsent context retries), whereas turns stopped by `UNGUARDED_TOOLS` guard (`reply.blocked`) or `outcome === "timeout"` immediately drop and close `chatSession` so a compromised or hung session is never reused. On every full workspace switch/close (including same-Primary `[A, B] -> [A, C]` and `A -> A` resets), `onWorkspaceFullReset` and `workspaceResetEpoch()` tear down Agent/store/Tidy state and abort mid-preparation `askAbout` and pending dialogs cleanly without cross-workspace leaks (`C2-01`, `C2-09`).
- For `REQ-21`, the session has the file tools at every question that is asked with them (`editorSessions` in `src/bun/agent.ts`), the first and the later ones. A question asked before opencode has listed the chosen model waits for it (`modelListed()`, 15 seconds at most), since what a model can do is not known until then and the question would go without the tools. Without a level of the user's own such a turn is asked at `checkedTurnLevel()`, the least the model has (ADR 0079); the box says `Reasoning auto`. `reference` answers from the language server's list through `referenceSaid()` (ADR 0078), and in a file that the agent made every finding is told after each edit.
- For `REQ-06`, the ticket is the one the question names (`ticketNamedIn()`), then the one the conversation was asked about, then the pinned one, the file's and the only one under way. `codeForQuestion()` takes the selection, or else the procedure at the caret from the server's document symbols (cut at `3500` characters for a small model); outside any procedure the whole script goes when it fits, and a larger model gets the rest of the script beside a procedure, once a conversation (ADR 0073); the composer and the transcript name it, or say `No code goes with this question` (ADR 0067). Every limit below is the one for a small or paid model: `contextBudget()` in `src/shared/contextBudget.ts` makes it larger by the context size opencode reports, up to `160,000` characters in all. The SSL essentials go along once in every conversation, whatever is in front (asked from a ticket without them, a model wrote Visual Basic), and once in a conversation so do the names of the project's scripts (`scriptsSaid()`) and the tables its code names. On a larger model the related tickets, and the others of the epic, bring what done looks like. For `REQ-06` and `REQ-07` (`I3`, `Q3`, `B1`, ADR 0057, ADR 0058), `composeQuestion()` adapts prompt framing to the active persona's `permissionProfile` (`"sandbox"` keeps non-editing prose, `"read-only"` allows workspace read/search while keeping code proposals in fences, `"interactive"` aligns with approval-gated edits), and `prepareContextDelta()` enforces `MAX_WORK_PROMPT_CHARS` (`18,000`) incrementally via `createContextAccumulator()` in priority order: Persona (`3200`, skipped when loaded natively by opencode via `agent`) → Skills (`3500`, skipped when passed natively via `skills[]`) → File-scoped `applyTo` Instruction Rules (`<=4`, `1800` each, matched linearly via `matchesApplyToGlob` with quiet `Rules (N)` context pill) → Live Diagnostics (`withDiagnostics`, default `true`, gated strictly on `isAllowedWorkspaceFile` so hidden `.ssl-studio/*`/`.git/*`/outside-workspace files never leak, errors & warnings only, `<=25` items / `2400` chars with rule-code `diagnosticFixHint()` guidance, source-accurate `LIVE STARLIMS-LSP DIAGNOSTICS` vs `LIVE DIAGNOSTICS` headers, and a toggleable `Diagnostics (N)` chip) → Ticket work (`workPrompt`) → Git diff (`9500`, scoped to the active file's Git repository with Primary fallback and repository label in multi-root, `Q3`) → Governing docs (`<=6`, `1800`/`1400`, spanning active and modified code files across all open workspace roots/repos, `Q3`) → `STATE.md` (`1800`) → Schema (`<=25`) → Referenced tables (`<=6`, `4500`, skipping comments via `searchableText`) → Registries (`<=15` ticket rows or `<=10` summaries) → Attached files (`3500` each, allowed from any open workspace folder via `isInsideWorkspace`, `B1`). Selecting a persona auto-attaches its declared `skills`, merges Hub and live opencode runtime skills/agents in pickers, and resets `chatSession`. `WorkspaceCollection.read()` / `WorkspaceFiles.read()` refuse `.git` metadata (directly or via symlink) and closed workspaces (`C3-02`), and `isAllowedWorkAttachment()` blocks control chars and `.git`/`.ssl-studio` ancestor segments (`C3-15`). Each slice is FNV-1a hashed so unchanged slices are skipped in subsequent turns, edited slices resend as `(updated)`, dropped slices are never marked sent, and hashes commit only on `outcome === "succeeded"`. A debounced (`250ms` edit/cursor settle + `350ms` query) token meter estimates `~chars/4` and warns at `>3500` tokens on local models or when any slice is omitted.
- For `REQ-08` and `REQ-09`, starters, prompts, and the inline `/` slash-command picker (`parseSlashDraft`, `substitutePromptArguments` expanding `$ARGUMENTS`/`$1..$N` from both Hub `.opencode/commands/*.md` / `.github/prompts/*.prompt.md` / `docs/knowledge/prompts/*.md` and opencode `GET /api/command`, with optional `agent:` persona activation and keyboard `ArrowUp`/`ArrowDown`/`Tab`/`Enter`/`Escape` navigation) never send by themselves (ADR 0026, ADR 0057). A starter fills the composer. A command is written there as `/name ` (`pickCommand()`), takes what you add as its `$ARGUMENTS`, and is expanded when it is sent (`applySlashCommand()`), with what you wrote shown in the conversation (ADR 0074). `openAgentWithDraft()` prompts `"Replace your current Agent draft?"` before overwriting a different non-empty draft and attaches valid files from any open workspace root (`B1`).
- For `REQ-10` (`I4`, `B1`, `C3-02`, `C3-10`, `C3-12`), `markdown.ts` rewrites single-file `:line` links and standalone backticked workspace paths (outside fences and existing links) into `file-ref://` URIs, renders GFM with `<span class="task-box">` checkboxes (never `<input>`), shows every `<` as the sign it is that begins no whole element of those that lay words out (`LAYS_OUT`: a name such as `<gauge>`, a tag that nothing ends, `<svg>`), so that no word of a reply is lost, sanitizes with `REPLY_PURIFY_CONFIG` + `replyKeepsAttribute()`, and runs `finishMarkdown(..., { math: false })` so KaTeX never injects `<math>`/`<svg>`/`style`/`data-math` post-DOMPurify (`C3-10`), while resolving `[[wikilinks]]`, ticket keys, and `#tags`. Clicking or activating links handles `wiki:`/`file-ref://` case-insensitively, rejects `.git`/`.ssl-studio`/hidden dotfiles/control chars before any read or open (`C3-02`), and resolves workspace files/lines/headings across all open multi-root folders including duplicate custom aliases (`C3-12`), tickets, or tag searches without ever navigating the webview.
- For `REQ-11` and `REQ-12` (`I4`, `I5`, `Q4`, `B6`, `B7`, `C2-02`, `C3-13`, ADR 0058, ADR 0059), `reviewProposedEdit()` takes the file the turn was about, or the active one, without asking (`Compare with another file…` browses), takes a block via `planMarkdownReviewExtraction()` (preserving full Markdown prose over inner snippets), puts each SSL block of the reply where its procedures or its first and last lines stand (`blocksInPlace()`, ADR 0074), blocks Accept on a reply that is only a piece when a procedure or selection was sent (`standsForScript()`), and on one that lacks the end of a procedure that was sent cut short (`lacksTheUnsent()`), preserves CRLF line endings when applying full-file blocks to closed CRLF files (`B7`), patches unified diffs via `applySimpleUnifiedDiff()` (accepting workspace-relative `<alias>/<rel>` multi-root headers while still rejecting mismatches/traversals and blocking Accept on failed patches), runs `lspSession.analyze(proposed, baseName(targetPath))` on `.ssl`/`.srvscr`/`.ds` files (attaching `No SSL errors` + hinted diagnostic notes), attaches ADR 0008 table checks on Markdown and CSV column checks on CSV/TSV, probes `session.scratchFixAll` on editable, unblocked SSL reviews when `starlims-lsp` advertises `source.fixAll` (suppressed on comment-only Tidy Step 5 via `disableQuickFix`) to offer a zero-token undoable `Quick Fix (N)` button (`canShowQuickFix`) that repairs mechanical issues locally (normalized to the proposal model's EOL, e.g. CRLF), refreshes caller-specific check badges (`No SSL errors` / `SSL language server check` / Tidy delta / Plan `No errors`) in place via `onRefreshChecks`, restores original checks/notes on `Ctrl+Z` back to `untouched`, surfaces a non-sending `Fix with Agent` button (`draftFixWithAgent` / `buildReviewFixPrompt`, gated by `!isReadOnly()`, forwarding refreshed checks and cleared notes without resurrecting stale notes, and omitted whenever the target is read-only) on reviews when any check fails or Accept is blocked, and verifies `reviewTargetRefusal()` on Accept before applying via `applyText()` (open) or `historyKeep` + workspace-epoch/open-tab re-check + `backend.write` + `historyChanged.fire` (closed; `C3-13`). `saveReplyAsSpec()`, `addReplyToPlanTests()`, and `answerOpenQuestion()` re-verify workspace epoch, read-only locks, and open tabs across awaits and clean up 0-byte files on failed spec writes (`C3-13`). When Primary OR a nested target doc folder (`docs/specs/`, `docs/knowledge/*`, `docs/tickets/`, `design/`) is locked Read-Only (`Q4`, `B6`, `C2-02`, `C2-P2-01`), the items of a reply's `Save as…` menu that write and `Export…` doc-write choices are disabled/omitted upfront with a read-only tooltip while `Copy`, `Review change`, and `Export → Copy formatted thread` remain available.
- For `REQ-13` (`I2`, `Q1`, `B2`, `B9`, `C2-05`, `C3-08`, `C3-11`), `AgentThreadsStore` stores workspace threads in `<dirs.data>/agent/<rootKey>.sqlite` keyed by workspace identity (`workspaceKey(ws)` = `ws.workspaceFile ?? ws.id ?? ws.root`, consistent across `state.ts`, `Agent.tsx`, and `store.ts` `deleteThread()`, `B2`), with lazy creation, content-addressed gzipped blobs, UTF-8 byte-safe entry clamping, whitelisted `turn_json` metadata stripping prototype keys (`C3-08`), corrupt-SQLite quarantine (`*.corrupt-<stamp>`) with one-time notice (`B9`), pin/unpin protection, delete, clear (default `keepPinned = true`), and idempotent `importLegacy()` one-time migration from `localStorage`. Mutating `agentThread*` RPCs broadcast `agentThreadsChanged` via `Host.emitPeer` so sibling tabs refresh thread lists, invalidate stale cached entries on peer save, and clear deleted active threads (`C3-11`). When a saved `.ssl-workspace` file is open (`workspace.workspaceFile` set), `matchesExpectedWorkspace` and `deleteThread` match only `workspace.id` — never plain Primary `workspace.root` — so stale plain-folder RPCs cannot cross into the `.ssl-workspace` SQLite DB (`C2-05`). On `Save Workspace As…` (`Q1`), `backend.ts` migrates existing threads (including pins and entries) from the prior workspace DB into the newly saved `.ssl-workspace` DB via `AgentThreadsStore.migrateTo()` and the UI preserves the active conversation intact.
- For `REQ-14` through `REQ-18` (`I6`, `Q2`, `B4`, `B5`, `C2-02`, `C2-07`, `C2-11`, `C3-12`, ADR 0058), `startTidy()` pins the open workspace SSL tab (`keepTab`) and initializes the 6 `STEPS`, writing notes to non-colliding `design/<rel>.tidy.md` paths (disambiguating duplicate folder aliases and sanitizing dot-prefixed aliases; `B4`, `C3-12`) and refusing upfront whenever the script is a hidden dotfile or its folder, Primary, OR nested `design/` is read-only (`C2-02`, `C3-12`). Each step injects baseline `starlims-lsp` diagnostics (`formatDiagnosticsForPrompt`) plus `SSL_ESSENTIALS_GUARDRAIL` on code steps, and falls back gracefully to the built-in `fallbackSkillPrompt(step.skill)` when the `ssl-tidy-*` skill is not yet installed in `opencode`. Step 1 (`Context`) gathers LSP references and workspace `searchScan` callers across all open roots (`B4`; `callersSaid` discloses timed-out scans), plus the script's own linked ticket (`ticketForFile`, never an unrelated active ticket). Steps 2–6 require an existing context note. Every step is given where the procedures stand, where they are called and what is never used (`procedureOutline()`). A code step on a script of more than 60 lines is asked for its edits only, which `editsIn()` makes in the script; when one has no single place, the whole script is asked for (`pickPrimarySslBlock`). Standalone `UNCHANGED` outside fences (`isExplicitUnchanged`), or a script that comes back as it was, is no change. The last step is given the lines that differ from the script as the tidy began (`changedLines()`), and does not run when there are none. Code steps compute `evaluateTidyChecks()` (LSP findings delta, procedure/parameter shape equality, TextMate `codeOnly` comment-only verification on Step 5, and KB size — marking `ok: null` whenever LSP timed out or SSL grammar is unloaded), wire non-sending `Fix with Agent` on ReviewView, and apply accepted changes as one undoable `applyText()` edit guarded by both `mine === generation` and `startVersion` (`B5`). Note/report updates go through `ReviewView` guarded by `sameNote()`, and closed-file `.tidy.md` writes invoke `historyKeep` before `backend.write`, fire `historyChanged`, and bump `treeVersion` (`C2-07`). Live workspace mutations that change Primary, remove the tidied file's folder, or shift `notePath` (e.g. 1→2 root addition or folder alias rename) cleanly reset Tidy via `reconcileTidyWorkspace()` (`C2-11`). All Tidy steps run on `channel: "automation"`, keeping interactive chat clean.
- For `REQ-19` and `REQ-20`, multi-root support (ADR 0056) spans all open folders for context attachment, reply links, Tidy callers, and disambiguated note paths (`B1`, `B2`, `B4`, `C3-12`), while `tidyBlocked()`, Tidy step buttons, and Primary/nested-RO reply/export controls fail closed upfront on Read-Only folders (`B5`, `B6`, `Q4`, `C2-02`). In narrow (`720px`) viewports, `.panel-body.agent` scrolls vertically with bounded `.tidy` (`max-height` + `overflow-y: auto`), non-collapsing `.conversation` (`min-height: 120px`), unclipped `.composer`, and non-crushing `.panel-title` (`C2-04`). `src/bun/tools.ts` locates `opencode` (handling Windows `.cmd` shims via `shimCommand`/`verbatim`, bounded `64 KiB` stdout reads, process-tree cleanup, and `SSL_STUDIO_OPENCODE` JSON/space overrides; `C3-03`), and `src/bun/frames.ts` provides bounded `Content-Length` framing (`createFrameReader` / `frame`) shared by `lsp.ts` and `debug.ts`.

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). User settings UI (`agentModel`, `agentOwnModels`, `agentServerUrl`, `agentServerConfig`) and Agent Customizations / MCP trust live in [Settings, Themes & Customizations](settings-themes-and-customizations.md); Plan automation budgets live in [Planning Mode & Flowcharts](planning-mode-and-flowcharts.md).

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | `agent.withWork` | `"yes"` (def), `"no"` | Persisted in `localStorage`; toggles auto-detected ticket inclusion. |
| `KNOB-02` | `pickedTicket` | `null` (Auto def) | `null` (Auto), `""` (None), or ticket key; resets on workspace switch. |
| `KNOB-03` | `withSelection` | `true` (def), bool | Sends the selection, or the procedure at the caret, with the next prompt; resets on switch. |
| `KNOB-04` | Context chips | 7 bools (`diag` on) | 7 toggles: diagnostics (default on), refTables, schema, registries, state, gitDiff & govDocs. |
| `KNOB-05` | Attached context | Empty lists / `null` | `attachedFiles[]`, `attachedSkills[]`, `activeCustomAgent`; cleared by `cleanContext`. |
| `KNOB-06` | Model selection | First local (def) | User-only `agentModel` & `agentOwnModels`; empty resets to first local model. |
| `KNOB-07` | Thread pin/clear | `false` / `true` def | Per-thread `pinned` exempts from prune & default clear (`keepPinned = true`). |
| `KNOB-08` | Runtime timeouts | Module constants | `TURN=15m`, `API=60s`, `PROMPT=5m`, `START=30s`, `SSE=5s`, `SKILLS=5s/2s` (`I1`). |
| `KNOB-09` | Context budgets | `18000` chars cap | Per-slice caps `1800–9500`; `250ms` settle, `350ms` meter, `3500` local warn (`I3`). |
| `KNOB-10` | SQLite retention | `100` / `500` / `64M` | `100` unpinned threads, `500` entries, `180d` real-epoch TTL, `64 MiB` budget (`I2`). |
| `KNOB-11` | Fallback caps | `5x40` / `256k` | `localStorage` `5` threads × `40` entries (`16k`/entry, `256k` total); UI `200` (`I2`). |
| `KNOB-12` | Tidy bounds | `6` steps / `4` tools | Fixed 6 `STEPS`, `toolLimit: 4`, `60` search hits, `±15`-line diff fuzz (`I6`). |
| `CTR-01` | `AgentRuntime` | Pluggable interface | `agentRuntime.ts` (`configure`, `ask`, `models`, `skills`, `agents`, `commands`, `reload`). |
| `CTR-02` | Opencode HTTP/SSE | Any opencode ver | Basic auth, zero redirects, loopback/HTTPS/service attach, live reload & catalog sync. |
| `CTR-03` | Secret hygiene | Memory-only pw | Generated/service passwords never stored/logged; env stripped; `failureText` `<=400` chars. |
| `CTR-04` | Billing gate | Local or confirmed | `LOCAL_PROVIDERS`/`isLocalModelRef`; never defaults/auto-switches to paid; backend checks. |
| `CTR-05` | Sandbox & profiles | No tools + opt-in | Automation has no tools; the chat has the editor's (0076); profiles gate approvals. |
| `CTR-06` | Backend RPC API | `agent` + 7 thread | `agent(method, args)`, `agentThreads*` w/ `expectedRoot`, `agent` & `output:agent` events. |
| `CTR-07` | SQLite storage | Schema `v1` WAL | `<dirs.data>/agent/<key>.sqlite`; lazy open, 5 PRAGMAs, gzip `>=128 B`, `Serial`, quarantine. |
| `CTR-08` | Path confinement | Workspace safe only | `isAllowedContextPath`/`isAllowedWorkAttachment` block dotfiles, `..`, NULs, outside-root. |
| `CTR-09` | Reply XSS guard | Strict DOMPurify | Forbids media/forms/SVG/style/id/name/data-* & arbitrary classes; `contain: layout`. |
| `CTR-10` | Text truth/patch | ADR 0002 / 0003 | Edits via `ReviewView` + undoable `applyText`; single-file diff validation; zero SSL parsing. |
| `CTR-11` | Source invariants | Regression map | Preserves `r6a`/`r6b`/`agentPhase4Prep`/`r6AgentGitSearch` invariants (no static `../commands`). |
| `CTR-12` | Framing contract | `frames.ts` bounds | `Content-Length` UTF-8 framing; `MAX_HEADER=64 KiB`, `MAX_MSG=64 MiB`; bad-header resync (`I6`). |
| `CTR-13` | 27-theme AA & UI | `>=4.5:1` / narrow | Codicons only, keyboard a11y, WCAG AA across 27 themes (incl. Split Warm), wraps at `720px`. |
| `CTR-14` | Public repo/mocks | `AGENTS.md` | Tests use `fake-opencode.ts`/local mocks only; zero paid live calls, work code, or secrets. |

**Cross-cutting links:**
- Agent settings UI (`agentModel`, `agentOwnModels`, `agentServerUrl`, `agentServerConfig`), `USER_ONLY_SETTINGS`, and Agent Customizations / MCP trust (`mergeMcpIntoOpencodeConfig`, `validateAgentServerUrl`): [Settings, Themes & Customizations](settings-themes-and-customizations.md)
- Planning Mode Stage 2–5 automation, `planAgentHandoffOptions`, `looksCut`, and flowchart build triggers: [Planning Mode & Flowcharts](planning-mode-and-flowcharts.md)
- Multi-root workspace identity (`workspaceKey`), Primary ownership, `isInsideWorkspace`, `relativeInWorkspace`, and fail-closed Read-Only locks: [Multi-Root Workspaces](multi-root-workspaces.md)
- `ReviewView`, `reviewFlow`, `openReview`, `targetIsReadOnly`, and Git `gitDiff`/`gitTicketLog`: [Source Control & Review](source-control-and-review.md)
- Local history SQLite snapshots (`historyKeep`, `Before Replace`) and storage conventions: [Local History & Snapshots](local-history-and-snapshots.md), `.agents/skills/ssl-studio-storage/SKILL.md`
- Shared IPC types (`BackendApi`, `AgentModel`, `AgentStatus`, `AgentReply`, `AgentThread*`): `src/shared/protocol.ts`
- UI precedents, Solid 2.0.3 patterns, Codicons, and 27-theme WCAG AA contrast: [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), `.agents/skills/ssl-studio-ui-standards/SKILL.md`

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and validation/error recovery modes (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | Server lifecycle | `off`..`ready`/`fail` | Deduplicates concurrent `start()`; `resume()` syncs live server; `configure()` resets stale fail. |
| `STATE-02` | Turn & Stop FSM | `idle`..`stopping` | Tracks `preparing` lock & `Turns`; early Stop interrupts on first session event & rebinds. |
| `STATE-03` | Stream/tool split | Ordered bubbles | Streams `session.text.delta`; `session.tool.called` closes bubble; falls back to `reply.text`. |
| `STATE-04` | Context delta | Hash-tracked slices | Skips unchanged slices, resends `(updated)` on edits, commits hashes only on `succeeded`. |
| `STATE-05` | Thread hydration | Lazy SQLite load | Imports legacy `localStorage` once; guards `hydrateSeq`/`threadLoadSeq`/`deletedThreadIds`. |
| `STATE-06` | Workspace switch | Clean epoch reset | Flushes thread before `openFolder`; aborts turns/waiters; resets Tidy/context; drops late events. |
| `STATE-07` | Tidy step FSM | 7 step states | Transitions `pending`..`accepted`/`failed`; displaced review waits behind `Show review`. |
| `STATE-08` | Long thread/scale | Bounded & fast | Widens `50->200` msgs, caps `seenIds` (`10k`), live UI (`200`), & debounces meter `250/350ms`. |
| `STATE-09` | Draft handoff | Preserve unsent | A question sent while busy waits its turn; `openAgentWithDraft` asks before it writes over a draft. |
| `STATE-10` | Multi-root edits | In-place sync | Live root/Primary/RO/`Save Workspace As…` migrates threads (`Q1`), keeps key & locks RO. |
| `ERR-01` | Missing/bad tool | Clear refusal | Rejects missing binary, unreachable `/api/info`, bad URL, or missing remote password. |
| `ERR-02` | Start/turn timeout | Kill & interrupt | Kills hung child (`30s`), rejects bad/non-loopback stdout JSON, aborts & interrupts timed turn. |
| `ERR-03` | SSE drop / crash | Fail & reconnect | Fails waiters w/ real error (unmasked by dead server); retries `<=3x` (no 401/403/302); catches up. |
| `ERR-04` | Guard / loop / form | Interrupt & cancel | Interrupts `UNGUARDED_TOOLS` (empty text + drop session `Q5`) & `>toolLimit`; cancels forms. |
| `ERR-05` | Unconfirmed model | Refuse / revert | `verifyModelAllowed` rejects unconfirmed paid models; declining `decideModel` reverts select. |
| `ERR-06` | Missing skill/body | Fail cleanly | Rejects missing `skills[]` before prompt; Tidy marks failed on empty note or missing ```ssl. |
| `ERR-07` | Stale target edit | Refuse Accept | Blocks Tidy code on `startVersion`/`generation` drift, note on `sameNote`, & diff on file change. |
| `ERR-08` | Bad patch / LSP | Block / `ok: null` | Blocks Accept on failed unified diff; silent LSP or unloaded grammar marks Tidy checks `null`. |
| `ERR-09` | Corrupt DB/quota | Quarantine / trim | Corrupted blob degrades cleanly; corrupt SQLite quarantines (`B9`); quota trims fallback store. |
| `ERR-10` | RO / dotfile deny | Fail closed | Blocks RO Tidy & Primary doc writes upfront (`B5`/`B6`); blocks dotfiles, `..`, & outside paths. |

---

## 5. Design Deltas

Append-only chronological log of changes from the initial brownfield spec.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-05` | Initial brownfield | — | Drafted from ADRs `0002`–`0056`, `AGENT-INTEGRATION.md`, `ARCHITECTURE.md`, code & tests. |
| `2026-12-05` | Confirmed Q1-Q5 | Draft & B1-B12 | Locked Save-As migration, Tidy billing, MR Git scope, Clear/RO UX, guard session drop & I1-I6. |
| `2026-12-05` | Pass 1 QA ratchet | Tidy/ownModels | Reconcile Tidy on live Primary/folder edits; reactive ownModels billing; mid-turn/chip cleanups. |
| `2026-12-05` | Pass 2 QA ratchet | TDZ & Tidy race | Hoist effectiveModels/modelOf above preSendEstimate; use currentReviewSync in resetTidy/present. |
| `2026-12-05` | Promoted Active | Draft | Pass 3 independent qa-evaluator PASS (66/66 IDs, live 6-point visual & behavioral verification). |
| `2026-12-06` | Cycle 2 ratchet | C2-01..C2-11 | Same-Primary reset, nested RO (ADR 0005 design/), dispose/DB/EPIPE/IME/history guards & narrow CSS. |
| `2026-12-14` | Cycle 3 ratchet | C3-01..C3-15 | Hardened error/URL/env redaction, .git read, API caps, 2.3 guard, peer sync, math XSS & OS keys. |
| `2026-12-14` | Cycle 3 Pass 2 | C3-P2-01..04 | Peer active-thread reload, collision-proof notePath, falsy m.error guard & stale doc-write check. |
| `2026-12-14` | Cycle 3 Pass 4 | C3-P3-01..03 | Clear loadingThreadId on peer reload, handle automation vs chat busy & clear deleteThread flags. |
| `2026-12-14` | Cycle 3 Pass 5 | C3-P4-01..04 | Use isChatBusy on lazy-load, orthogonal peerClearPending, preserve local mutations & real tests. |
| `2026-12-14` | Cycle 3 Pass 6 | C3-P5-01..03 | Preserve surviving pinned guards on clearSavedThreads, migrate pending loads, & fix deleteThread. |
| `2026-12-14` | Cycle 3 Pass 7 | C3-P6-01..03 | Non-restoring migration sync, omit pinned on SQLite save, & track in-flight local pins/deletes. |
| `2026-12-14` | Cycle 3 Pass 8 | C3-P7-01..03 | Epoch-isolated ThreadSyncState tokens, clear .finally reconcile, & busy chat detach on migrate. |
| `2026-12-14` | Cycle 3 Pass 9 | C3-P8-01..03 | Guard in-flight deleteThread IDs, arm peerClearPending/prune eviction, & preserve pin on load. |
| `2026-12-14` | Cycle 3 Pass 10 | C3-P9-01 | Atomic saveWorkspaceAs pre-commit migration + synchronous workspaceFile/store swap/emit. |
| `2026-12-14` | Cycle 3 Pass 11 | C3-P10-01 | Deterministic migrateTo probe & rollback cleanup tests; independent qa-evaluator PASS (0). |
| `2026-12-14` | ADR 0057 blend | opencode v2.5.1 | Widened `<2.6.0`, service attach, reasoning, `/slash`, `applyTo`, native runtime & approvals. |
| `2026-12-14` | ADR 0058 SSL loop | Prompt & Tidy UX | Profile-aware `composeQuestion`, Diagnostics chip, SSL Review checks, Fix w/ Agent & Tidy fallback. |
| `2026-12-14` | ADR 0059 rule sync | Hints & Review fix | Synced 82 `DIAGNOSTIC_HINTS` 1:1 w/ LSP codes & added zero-token ReviewView Quick Fix (N) button. |
| `2026-12-14` | Phase B QA ratchet | Review & LSP fixes | Fixed caller check refresh, CRLF EOL sync, single-doc URI/range guards, Tidy Step 5 & undo reset. |
| `2026-12-22` | ADR 0062 no gate | `OPENCODE_RANGE` | Removed opencode version gating; settle staged model providers & refresh on SSE updates. |
| `2026-12-22` | Code named | Selection or nothing | The procedure at the caret goes along, and Send says what goes (ADR 0067). |
| `2026-12-23` | Piece of code | Accept is off | It would have removed the rest of the file under `No SSL errors` (ADR 0067). |
| `2026-12-23` | What goes along | Follows the cursor | After a review the line named the wrong procedure or none (ADR 0067). |
| `2026-12-23` | Procedure cut short | Accept can be off | A reply without the end that was never sent removed it (ADR 0067). |
| `2026-12-23` | Stopped reply | Token counts of 0 | It says only `stopped by you`. |
| `2026-12-23` | Notices | Over `Send` | They keep clear of the button (ADR 0070). |
| `2026-12-24` | Order of prompts | App's own first | The prompts kept in the project come first, each group under its heading (ADR 0026). |
| `2026-12-24` | Size of what goes | By the model | Limits follow the context opencode reports; a paid model keeps the small ones (ADR 0073). |
| `2026-12-24` | Outside a procedure | No code went | The whole script goes when it fits, and is named above `Send` (ADR 0073). |
| `2026-12-24` | Reasoning level | Turn failed | A level the model lacks is left out; checked work is asked without reasoning (ADR 0073). |
| `2026-12-24` | A long wait | No sign of time | A clock stands beside `Thinking…` and beside planning's progress (ADR 0073). |
| `2026-12-25` | Agent's edits | Saved by the user | Saved as made, Undo too; not in a file with unsaved work of the user's (ADR 0081). |
| `2026-12-25` | Agent's own file | Not written anew | `create` writes it anew as long as it is as the agent left it (ADR 0081). |
| `2026-12-25` | Look-up in words | Always a list | A sentence that no entry has 45% of, by weight of its words, is told there is nothing (ADR 0078). |
| `2026-12-25` | Conversation | A line a step | Steps and thoughts fold into a line each; answers and changed files stand (ADR 0082). |
| `2026-12-25` | Asking again | Answered as if new | It is told that it asked before, and the turn is ended when it goes on (ADR 0082). |
| `2026-12-25` | Search by name | Only in texts | `search` finds a file by its name too, one it has just made included. |
| `2026-12-25` | Ticket at hand | The epic's | A ticket that names the script in plain words comes first; tests have their script's. |
| `2026-12-25` | After Keep / Undo | Keyboard nowhere | It goes to the next file's Keep, then to the question. New conversation also has it there. |
| `2026-12-25` | File it makes | Took the keyboard | It opens in front, and the keyboard stays where it is. |
| `2026-12-25` | Question's box | Three lines high | It grows with the question, to half of the window. |
| `2026-12-25` | Answer or text | Any answer | Only an answer that stands for the document is offered as its new text. |
| `2026-12-25` | How a turn ended | A pale line | A turn that was stopped says so in a box of its own, with Continue. |
| `2026-12-25` | Layout | Always ours | A new script is to look like those beside it; ours is for a project without any. |
| `2026-12-25` | Starters | About code | A ticket and a document have questions of their own. |
| `2026-12-25` | Going in circles | Ended after ten | No answer from the third time on; its closing words are asked for (ADR 0088). |
| `2026-12-25` | Many files changed | A line each | More than three in one stretch are one line with the sum, opened by a click (ADR 0088). |
| `2026-12-25` | Staged or committed | Still asked about | Whoever stages or commits a file whole has kept the agent's change in it (ADR 0088). |
| `2026-12-25` | Answer out of sight | Nothing to see | The panel's button has a mark until the panel is shown, and says "at work" before (ADR 0088). |
| `2026-12-25` | What it cannot do | Not said | It is told that it runs nothing, and marks no number as worked out that it has not read. |
| `2026-12-25` | Smaller panel | Scrolled away | The conversation stays at its end when the window or the list of files makes it lower. |
| `2026-12-25` | Findings of an edit | Text by itself | The agent is told what the file in the project has: calls that name nothing as well. |
| `2026-12-25` | List of changes | Lines only | Each file says how many new problems it has, and the number leads to the first. |
| `2026-12-25` | Changed and back | Counted as changed | The conversation says that it was changed back, and counts files as the list does. |
| `2026-12-25` | Written anew | Stayed in the list | A file whose agent lines were rewritten by hand and committed is decided, and is taken off. |
| `2026-12-26` | Question while busy | Kept in the box | It waits over the box and goes when the turn ends. Each can be edited or taken back (ADR 0094). |
| `2026-12-26` | The person's lines | Agent wrote over | What is written or taken out by hand during a turn stays so for that turn (ADR 0094). |
| `2026-12-26` | A new file | Came to the front | It opens behind while the keyboard is in an editor or a box. |
| `2026-12-26` | Agent at work | Said in the panel | The status bar says it too, and a commit asks before it takes a half-done file. |
| `2026-12-26` | On the way | Stood as an answer | "Let me read two more files" goes in the Thoughts line above its steps (ADR 0094). |
| `2026-12-26` | Written as a whole | Lost corrections | The person's lines hold however the agent writes the file, and under its new name (ADR 0094). |
| `2026-12-26` | Question in a build | Took a unit's turn | It waits for the whole build, tidy step or mend, and is asked about its own file. |
| `2026-12-26` | Command that waits | Sent as plain text | `/review` typed while the agent works is asked by itself, after what waits already. |
| `2026-12-26` | Answer, then a check | Folded away | The last words of a turn that is over stand in the conversation. |
| `2026-12-26` | What it cannot do | It said "committed" | It is told that it cannot commit, and to say what is left to commit. |
| `2026-12-26` | Undo | Without a word | It says which files are back. The agent is told next time, in the conversation that did it. |
| `2026-12-26` | Folder changed | Turn ended, unsaid | It says that the agent was stopped, and the turn has “Ask again”. |
| `2026-12-26` | What was not run | In the code, ticked | It goes into the answer: no comment says it, and no such point of a ticket is ticked. |
| `2026-12-26` | A lone “/” | Was sent | It asks for the list of commands, and nothing of the agent. |
| `2026-12-26` | Table in an answer | Wider than panel | Its cells wrap, and a name goes on to the next line after `/`, `.` or `_`. |
| `2026-12-26` | Script to go by | Never sent | A new script is asked to look like one of the project's. The turn says whose beginning went. |

---
| `2026-12-27` | Typed beside agent | Counted as its own | Lines typed beside the agent's are neither counted as its change nor taken by Undo (ADR 0106). |
| `2026-12-27` | Looks and no change | Nothing was said | Every 40 looks before its first change the agent is told to begin with what it knows. No limit. |
| `2026-12-27` | Search of the agent | A line per hit | A line that has the word more than once is given once. |
| `2026-12-27` | A script written anew | Only its own | The agent may write a file anew once it has read every line of it in the turn (ADR 0107). |
| `2026-12-27` | Question box | `Ctrl+Enter` sent | Enter sends, `Shift+Enter` makes a line, `Ctrl+Enter` goes on sending (0109). |
| `2026-12-27` | Lists of changes | Always explained | The agent is told how to fill one in only where some script keeps one in its heading. |
| `2026-12-27` | Files changed | Five in sight | The list takes up to a third of the window before it scrolls. |
| `2026-12-27` | Undo of the agent | Saved it all | What the person has not saved stays unsaved, and it is said (0106). |
| `2026-12-27` | Undo after a stash | Put a change back | There is nothing to undo any more, and that is said (0106). |
| `2026-12-27` | Marks of the agent | On other lines too | On the lines the agent wrote and that still stand, and on no other. |
| `2026-12-27` | Written anew | One line at a time | A refusal names all that is unread. A script that went along whole counts as read (0107). |
| `2026-12-27` | Typing meanwhile | Saved along | What is typed while the agent's change is being saved is neither saved nor counted as its own. |
| `2026-12-27` | What the disk has | Not always so | After Undo it is said where the file on the disk still has the agent's change, and only there. |
| `2026-12-27` | Keep while saving | The save undid it | Undo waits for a save that is under way, and what was kept is not asked about again. |
| `2026-12-27` | A question's words | Its brackets cut off | It is shown as typed, and what went with it stands apart. |
| `2026-12-27` | A correction | With another ticket | It goes with the ticket its question was made for, until another is made active (`REQ-06`). |
| `2026-12-27` | Two browser tabs | Each kept its list | What is kept or undone in one is so in the other (`REQ-21`). |
| `2026-12-27` | The agent's check | The server's alone | It also names columns that the project's tables do not have (ADR 0114, `REQ-21`). |
| `2026-12-27` | Typing beside it | Every box was shut | Its edit waits half a minute for a box in that file to be left, then says why it was not made. |
| `2026-12-27` | A silent server | No edit was made | The agent's edit is made after some 8 seconds, and is told that it was not checked. |
| `2026-12-27` | A data file's faults | All called new | Only what the agent's edit brought is named beside its change. |
| `2026-12-27` | Two browser tabs | A long list was lost | A list too long to be stored stays, and the marks go with what the other tab kept. |
| `2026-12-27` | Waits for you | “Writing a change…” | The panel says that it waits until the line or cell you type in is left (`REQ-21`). |
| `2026-12-27` | Change not made | Claimed as made | A line of the app's own below the answer names what was not changed, and why (`REQ-21`). |
| `2026-12-27` | Server is away | “Can take a while” | The panel says that it cannot be reached, and how often it was tried (`REQ-04`). |
| `2026-12-27` | No answer at all | “Continue” | Where the agent had not begun the button is “Ask again” (`REQ-04`). |
| `2026-12-27` | Command, no answer | Asked as words | “Ask again” runs the command once more, with its script (`REQ-04`). |
| `2026-12-28` | Files of one name | README.md, twice | Each row of changed files has its folder, and its buttons say it (`REQ-21`). |
| `2026-12-28` | File thrown away | Listed, read again | One the agent made that is gone is not listed; a stash that brings it back does (`REQ-21`). |
| `2026-12-28` | Made by hand again | Listed as agent's | A new file or document made here where the agent's was thrown away is not listed (`REQ-21`). |
| `2026-12-28` | Rewritten, stashed | Dropped from it | What a stash brings back is listed again, whatever its text is by now (`REQ-21`). |
| `2026-12-28` | Every way to make it | Two of them counted | Saved under a name, from a link, a template or an import: it is the person's own (`REQ-21`). |
| `2026-12-28` | Colleague's file | Listed as agent's | What a branch or a pull puts where the agent's was is not listed, nor undone (`REQ-21`). |
| `2026-12-28` | Project set up | Listed as agent's | What the set-up makes where the agent's was thrown away is the person's own (`REQ-21`). |
| `2026-12-28` | Ticket under the box | Of the last question | Gone as soon as another conversation is opened or begun, or one deleted (`REQ-07`). |
| `2026-12-28` | Name in < and > | Gone from a reply | What begins no whole element that lays words out is shown as the words it is (`REQ-10`). |
| `2026-12-28` | Tag left open | Hid what followed | It is shown as words, and what follows is laid out as ever (`REQ-10`). |
| `2026-12-28` | Role in a reply | Read as an alert | A role or an `aria-` mark of its own is dropped, but for the box of a task (`REQ-10`). |
| `2026-12-28` | Picture in a reply | Left out, no word | It is a link to it, with what the reply calls it. Nothing loads by itself (`REQ-10`). |
| `2026-12-28` | Ticket under the box | Active, then file's | It is the one of the commit box; the active one is named beside it (`REQ-07`, ADR 0126). |
| `2026-12-28` | Closed ticket | Went along | Its chip goes for the next open one, unless it was chosen when closed (`REQ-06`, `REQ-07`). |
| `2026-12-28` | Picture in a link | Broke the link | At any depth in a link it is only its words (`REQ-10`). |
| `2026-12-28` | Name of a picture | Shown as encoded | It reads as a person wrote it. One given as data is “Picture” (`REQ-10`). |
| `2026-12-28` | Name of the model | Keyboard on nothing | The list of models that takes its place has the keyboard (`REQ-03`). |
| `2026-12-28` | Question, a command | First blank was lost | Back in the question the blank is typed; a second Enter does not send it (`REQ-04`). |
| `2026-12-28` | File left out | Keyboard on nothing | The question has the keyboard, and the next words are typed there (`REQ-07`). |
| `2026-12-28` | One change kept | Kept the next too | The next file has the keyboard, and one press too many keeps nothing (`REQ-21`). |

## 6. Verification & Traceability

Verified `66/66` by deterministic test suites and Cycle 3 independent `qa-evaluator` live verification (`2026-12-14`).

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, contract` | `test/agentTidyAssurance.test.ts`, `test/agent.test.ts` (B12, StatusBar) |
| `REQ-02` | `PASS` | `unit, contract` | `test/agentTidyAssurance.test.ts`, `test/agent.test.ts` (no tools, MCP, Q5) |
| `REQ-03` | `PASS` | `unit, live-ui` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` (B8) |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/agentTidyViewAssurance.test.ts`, `test/agentTidyAssurance.test.ts` (B3) |
| `REQ-05` | `PASS` | `state-machine` | `test/agentTidyViewAssurance.test.ts`, `test/agentTidyAssurance.test.ts` (Q5) |
| `REQ-06` | `PASS` | `unit, pairwise` | `test/sslStarterPackAndPromptsAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `REQ-07` | `PASS` | `pairwise, live-ui` | `test/sslStarterPackAndPromptsAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts`; live UI |
| `REQ-08` | `PASS` | `unit, live-ui` | `test/agentTidyViewAssurance.test.ts`, `test/r6bAgentViewAndTidy.test.ts` |
| `REQ-09` | `PASS` | `unit, live-ui` | `test/sslStarterPackAndPromptsAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `REQ-10` | `PASS` | `unit, contract` | `test/agentTidyViewAssurance.test.ts` (B1 multi-root links, XSS, task-box) |
| `REQ-11` | `PASS` | `unit, contract` | `test/sslStarterPackAndPromptsAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `REQ-12` | `PASS` | `unit, live-ui` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` (B6) |
| `REQ-13` | `PASS` | `unit, state-machine` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` (Q1) |
| `REQ-14` | `PASS` | `unit, live-ui` | `test/sslStarterPackAndPromptsAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `REQ-15` | `PASS` | `unit, contract` | `test/agentTidyViewAssurance.test.ts` (B4 multi-root notePath & callers) |
| `REQ-16` | `PASS` | `unit, state-machine` | `test/agentTidyViewAssurance.test.ts` (Pairwise #3, B5 checks & guards) |
| `REQ-17` | `PASS` | `unit, state-machine` | `test/agentTidyViewAssurance.test.ts`, `test/pass4MainLowsAgent.test.ts` |
| `REQ-18` | `PASS` | `contract` | `test/agentTidyViewAssurance.test.ts` (isolated automation channel & logs) |
| `REQ-19` | `PASS` | `unit, live-ui` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `REQ-20` | `PASS` | `unit, contract` | `test/agentTidyAssurance.test.ts` (tools.ts, shimCommand, frames.ts) |
| `REQ-21` | `PASS` | `unit, live-ui` | `test/agentTidyViewAssurance.test.ts`, `test/agent.test.ts` |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/agentTidyAssurance.test.ts` (Pairwise #2 auto ticket work toggle) |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/agentTidyAssurance.test.ts` (Pairwise #2 pickedTicket Auto/None/Key) |
| `KNOB-03` | `PASS` | `pairwise, live-ui` | `test/agentTidyAssurance.test.ts` (Pairwise #2 selection toggle) |
| `KNOB-04` | `PASS` | `pairwise, live-ui` | `test/sslStarterPackAndPromptsAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts`; live UI |
| `KNOB-05` | `PASS` | `pairwise, live-ui` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `KNOB-06` | `PASS` | `pairwise, live-ui` | `test/agentTidyAssurance.test.ts` (Pairwise #1 model & ownModels gate) |
| `KNOB-07` | `PASS` | `unit, live-ui` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `KNOB-08` | `PASS` | `unit` | `test/agentTidyAssurance.test.ts` (turn timeout abort & reconnect timing) |
| `KNOB-09` | `PASS` | `unit, pairwise` | `test/agentTidyAssurance.test.ts` (18K char budget & overflow drop) |
| `KNOB-10` | `PASS` | `unit` | `test/agentTidyAssurance.test.ts` (SQLite retention, pins & orphan GC) |
| `KNOB-11` | `PASS` | `unit` | `test/agentTidyViewAssurance.test.ts` (localStorage 5x40 & 256k trim) |
| `KNOB-12` | `PASS` | `unit` | `test/agentTidyViewAssurance.test.ts` (Pairwise #3 6 STEPS & diff fuzz) |
| `CTR-01` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts` (AgentRuntime & extractReplyParts) |
| `CTR-02` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts` (Pairwise #1 Basic auth, redirect, URL) |
| `CTR-03` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts` (failureText <=400 scalar, no secrets) |
| `CTR-04` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts` (Pairwise #1 verifyModelAllowed) |
| `CTR-05` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts` (16 denies, conditional MCP, guards) |
| `CTR-06` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts` (backend RPC + Q1 Save Workspace As) |
| `CTR-07` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts` (SQLite v1, 5 PRAGMAs, B9 quarantine) |
| `CTR-08` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `CTR-09` | `PASS` | `contract` | `test/agentTidyViewAssurance.test.ts` (REPLY_PURIFY_CONFIG, task-box) |
| `CTR-10` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts` (B7 unified diff & ReviewView edits) |
| `CTR-11` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `CTR-12` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts` (frames.ts bounds & header resync) |
| `CTR-13` | `PASS` | `contract, live-ui` | `test/agentTidyViewAssurance.test.ts` (27-theme AA sweep, B10/B11) |
| `CTR-14` | `PASS` | `contract` | `test/agentTidyAssurance.test.ts` (public-repo & mock-only scan) |
| `STATE-01` | `PASS` | `state-machine` | `test/agentTidyAssurance.test.ts` (B12 off/ready/failed reset) |
| `STATE-02` | `PASS` | `state-machine` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `STATE-03` | `PASS` | `state-machine` | `test/agentTidyViewAssurance.test.ts` (B3 delta & tool bubble split) |
| `STATE-04` | `PASS` | `state-machine` | `test/agentTidyAssurance.test.ts` (Pairwise #2 delta hash tracking) |
| `STATE-05` | `PASS` | `state-machine` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `STATE-06` | `PASS` | `state-machine` | `test/agentTidyViewAssurance.test.ts` (workspace switch epoch isolation) |
| `STATE-07` | `PASS` | `state-machine` | `test/agentTidyViewAssurance.test.ts` (Pairwise #3 7 Tidy step states) |
| `STATE-08` | `PASS` | `unit, state-machine` | `test/agentTidyAssurance.test.ts` (50->200 widening, extractNewMessages) |
| `STATE-09` | `PASS` | `state-machine` | `test/agentTidyAssurance.test.ts` (a question waits while busy) |
| `STATE-10` | `PASS` | `state-machine` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `ERR-01` | `PASS` | `unit` | `test/agentTidyAssurance.test.ts` (range, remote HTTP/pw, missing tool) |
| `ERR-02` | `PASS` | `unit` | `test/agentTidyAssurance.test.ts` (turn timeout abort & error report) |
| `ERR-03` | `PASS` | `state-machine` | `test/agentTidyAssurance.test.ts` (401 no-retry, 302 error, SSE drop) |
| `ERR-04` | `PASS` | `unit` | `test/agentTidyAssurance.test.ts` (UNGUARDED_TOOLS blocked + form cancel) |
| `ERR-05` | `PASS` | `unit` | `test/agentTidyAssurance.test.ts` (Pairwise #1 unconfirmed paid reject) |
| `ERR-06` | `PASS` | `unit` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `ERR-07` | `PASS` | `unit` | `test/agentTidyViewAssurance.test.ts` (B5 startVersion/gen, stale diff) |
| `ERR-08` | `PASS` | `unit` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `ERR-09` | `PASS` | `unit` | `test/agentTidyAssurance.test.ts`, `test/agentTidyViewAssurance.test.ts` |
| `ERR-10` | `PASS` | `unit, contract` | `test/agentTidyViewAssurance.test.ts` (B5/B6 RO & dotfile/traversal) |

---

## 7. Open Questions & Ambiguities

- None. All Phase 1 product-intent questions (`Q1`–`Q5`), inferred behavior groups (`I1`–`I6`), and defects (`B1`–`B12`) were confirmed by the user on `2026-12-05` and incorporated into Sections 1–4 above.
