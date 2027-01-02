# Feature: Debugger & Data Source Runner

- **Status:** `Active`
- **Area:** `src/bun/debug.ts`, `src/bun/debugStore.ts`, `src/bun/localSqlRunner.ts`, `src/bun/localSqlWorker.ts`, `src/shared/debugProtocol.ts`, `src/shared/sqlDataSource.ts`, `src/view/debug/store.ts`, `src/view/panels/Debug.tsx`, `src/view/panels/DebugConsole.tsx`, `src/view/editor/debugMarks.ts`, `src/view/settings/DebugSettingsSection.tsx`
- **Last Verified:** `2026-12-08`
- **Related Docs:** [ADR 0055](../adr/0055-pluggable-debugger-and-data-source-runner.md), [ADR 0038](../adr/0038-an-sql-data-source-is-shown-and-formatted-as-sql.md), [DEBUGGER-PROTOCOL.md](../DEBUGGER-PROTOCOL.md), [STARLIMS-DEBUG-BRIDGE.md](../STARLIMS-DEBUG-BRIDGE.md), [Multi-Root Workspaces](multi-root-workspaces.md), [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0003](../adr/0003-the-language-server-owns-ssl.md), [ADR 0015](../adr/0015-what-is-not-ssl-is-read-here.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md), [ADR 0053](../adr/0053-settings-editor-and-agent-customizations.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers need to run and debug server scripts (`.ssl`, `.srvscr`), data sources (`.ds`), and SQL queries (`.sql`) directly inside SSL Studio—setting breakpoints, supplying typed parameters, stepping through live or captured execution, inspecting variables/watches/call stacks, viewing tabular Data Source results, tracing SQL queries, and checking database mutations—while keeping SSL Studio strictly public, clean-room, and free of any built-in SSL parser or interpreter (ADR 0003). The subsystem pairs ADR 0038 SQL-mode `.ds` detection/formatting with three pluggable execution backends (`starlims-http`, `local-sql`, and `dap-stdio`) behind one shared UI and protocol (ADR 0055).

**Non-goals (explicitly out of scope):**
- Implementing an SSL parser, tokenizer, evaluator, or interpreter inside SSL Studio; all SSL symbols, procedures, `:PARAMETERS`, and lexical tokens come from `starlims-lsp` (ADR 0003).
- Bundling or referencing any private/restricted conformance runtime, deployment host, or STARLIMS work code (`AGENTS.md`, ADR 0055).
- Executing against Production STARLIMS environments or persisting bridge credentials in settings, workspace files, `localStorage`, or SQLite.
- Mutating workspace source files to store breakpoints, watches, or parameter drafts (ADR 0002, ADR 0052).
- Supporting persistent/file-backed SQLite databases in `local-sql`; local fixture runs are strictly ephemeral `:memory:` sandboxes.

---

## 2. Current Behavior

Observable, testable behaviors backed by ADR 0055, ADR 0038, [DEBUGGER-PROTOCOL.md](../DEBUGGER-PROTOCOL.md), [STARLIMS-DEBUG-BRIDGE.md](../STARLIMS-DEBUG-BRIDGE.md), and confirmed user decisions.

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Pluggable backends | Launch / health | Supports `starlims-http`, `local-sql`, and `dap-stdio` behind one shared RPC and UI (ADR 0055). |
| `REQ-02` | SQL `.ds` detection | Open / edit `.ds` | `sqlBodyStart` uses LSP lexical tokens (or line-1 SQL) to switch `.ds` to SQL mode (ADR 0038). |
| `REQ-03` | SQL `.ds` format | Format document | Formats SQL below directives while leaving leading SSL directives untouched (ADR 0038). |
| `REQ-04` | Local SQL runner | Run SQL / SQL `.ds` | Executes in ephemeral `:memory:` `bun:sqlite` honoring `sqlStartLine` and workspace fixtures. |
| `REQ-05` | Fixture discovery | Auto or explicit | Takes every `.sql` of the open roots' schema folders, DDL first; explicit `[]` runs none (ADR 0113). |
| `REQ-06` | SQL param binding | `?p?` / `@p` SQL | Binds `?param?` and `@param` (excl. `@@sys`) outside strings/comments/idents as positional `?`. |
| `REQ-07` | `:NULLASBLANK` | Leading `.ds` hdr | Strips `.ds` directives; renders `NULL` as `""` while preserving `nullCells` badges. |
| `REQ-08` | Local DB diff | DML / DDL run | Snapshots `main` tables pre/post run (before rollback) and reports row/schema diffs. |
| `REQ-09` | Bridge health gate | Health / launch | Calls `GET /health` fail-closed before every run; blocks Production or missing `production: false`. |
| `REQ-10` | Bridge execution | Run on Dev bridge | Posts to `/run-script`, `/trace-script`, or `/run-datasource` with dotted `Category.Name`. |
| `REQ-11` | Trace Replay step | `traceFrames` hit | Steps flat +1/back/slider; pauses on BPs; emits logpoint `logMessage` without pausing. |
| `REQ-12` | DAP stdio session | Launch DAP binary | Speaks DAP lifecycle, saves `initialize` caps, enables `Step Back` if `supportsStepBack`, dedups BPs. |
| `REQ-13` | Custom DAP events | DAP extension evt | Ingests `ssl/dataSourceResult`, `ssl/sqlEvent`, `ssl/dbDiff`, and `ssl/traceReplay`. |
| `REQ-14` | Gutter breakpoints | Click / `Ctrl+F9` | Left-click/`Ctrl+F9` toggles BP; right-click menu toggles enable, condition, logpoint, remove. |
| `REQ-15` | BP edit tracking | Edit code lines | Tracks BP line shifts and full-line deletes (250ms) without collapsing on Format/Undo. |
| `REQ-16` | Run & Debug panel | Open Debug view | Picks backend, target (follow/pin), LSP proc, params, fixtures, Vars, Watch, Stack, BPs. |
| `REQ-17` | Param discovery | Open / edit target | Populates params from LSP `:PARAMETERS` or SQL `?p?`/`@p` merged with saved drafts. |
| `REQ-18` | Debug bottom panel | Output / run done | Shows Console REPL, paginated Result Grid (CSV/JSON/cell copy), SQL Trace, and DB Diff. |
| `REQ-19` | Context-aware keys | Keys while active | Active debug takes `F5`/`F10`/`F11`/`Shift+F11`/`Shift+F5`; idle keeps Sublime keys (ADR 0034). |
| `REQ-20` | Persisted state | Edit BP/watch/prm | Saves BPs, watches, recent params (LRU 60), and fixtures per workspace in SQLite (ADR 0052). |
| `REQ-21` | Shell & path sync | Rename/del/status | Updates Status bar, Run/View menus, Command Palette, and remaps/prunes paths on rename/delete. |
| `REQ-22` | Settings UI section | Settings → Debug | Edits 5 User-only settings; locks in Workspace and Folder scopes; tests health & clears token. |
| `REQ-23` | Dirty buffer launch | Run unsaved file | Sends unsaved text to `local-sql`/`starlims-http`; auto-saves before `dap-stdio`. |
| `REQ-24` | Multi-root debug | Multi-root open | Spans open roots, keys DB by `workspace.id`, formats `<folder>/` labels, prunes removed roots. |

**Behavioral details:**
- For `REQ-02` and `REQ-03`, a language mode chosen manually in the picker stays until `Auto Detect` is chosen; format-on-save does not format SQL data sources or `.sql` files (ADR 0038).
- For `REQ-04`, `REQ-07`, and `REQ-08`, `local-sql` supports `CREATE TEMP TABLE` without shadowing `main` tables in DB Diff, tracks `GENERATED ALWAYS` virtual/stored columns via `PRAGMA main.table_xinfo`, hashes `BLOB` values >64 bytes via SHA-256 for diff accuracy, and wraps duplicate-column `SELECT`/`WITH`/`VALUES` queries in a bounded subquery (`LIMIT maxRows + 1`) to preserve streaming caps. `DebugLaunchRequest.sqlStartLine` passes `doc.sqlBodyLine` from `sqlDataSource.ts` so SQL `.ds` files with SSL comment banners (`/* ...;`) and header directives (`:PARAMETERS`, `:DEFAULT`, `:NULLASBLANK := true;`, plus `:DECLARE`/`:INCLUDE` when LSP supplies `sqlStartLine`) parse cleanly while offline SSL-mode `.ds` files fail closed.
- For `REQ-05`, fixture auto-discovery takes every `.sql` below `<primaryRoot>/<project.schema || "schema">/` on the true Primary folder (resolved by `primary` / `ws.root`, independent of Explorer display order) plus `<project.schema>` and `"schema"` fallback across secondary roots on each `debugHealth`/`debugLaunch`, deduplicated by `fileKey`, a library's before the project's, and ordered by what the files make and need (ADR 0113). A debug adapter is given those of `database/` alone. Explicit `fixtures` may point into any open workspace root.
- For `REQ-06` and `REQ-17`, `extractSqlPlaceholders` and `bindStarlimsSqlParams` discover and bind both `?param?` and `@param` (case-insensitively deduplicated, excluding `@@system` variables, string literals, quoted/bracketed/backtick identifiers, and comments), slicing at `doc.sqlBodyLine` when present.
- For `REQ-11`, Trace Replay expression evaluation (`TraceVariableStore.evaluateInFrame`) performs safe case-insensitive variable/field/index lookup (`Locals → Me → Publics → Session`, `.` or `:`, 1-based SSL array indexing including `aGrid[1, 2]`) with no SSL expression evaluator. `Step Over`, `Step Into`, and `Step Out` advance flatly by `+1` trace step for v1; logpoints emit `[Logpoint] <message>` to Debug Console without pausing, while normal and conditional breakpoints pause.
- For `REQ-12`, `DebugManager` persists DAP `initialize` capabilities (`supportsStepBack`, etc.) onto `DebugSessionState.capabilities`; the Debug toolbar and `Run → Step Back` enable Step Back during paused `dap-stdio` sessions whenever `supportsStepBack === true`. Same-line snapped DAP breakpoints are deduplicated cleanly in `syncDapBreakpointsForFile`.
- For `REQ-14` and `REQ-16`, `DebugPanel` caches last-ready LSP symbols and SQL `.ds` language modes across tab closes and panel unmount/remount, reads closed pinned targets from disk (`session.scratchSymbols` / `backend.read`), and never puts `data-autofocus` on the Run button. Cold `Ctrl+Shift+F5` launches top-level (`procedure: undefined`) until a procedure is chosen in the panel.
- For `REQ-14`, a breakpoint is marked in the open text (`followOpenTexts` in `debugMarks.ts`), so that it goes with its line whoever writes and whether an editor shows the script or not. Lines that change place are known by what they say (`linesAfter` in `lineMoves.ts`): moved, sorted, joined, laid out anew or written by another program. A breakpoint goes with a line that is deleted, and Undo brings both back; after Undo and Redo each is at the line where it was in that text. A line that another program both moves and rewrites in one step is not known again.
- For `REQ-18`, Result Grid paginates at 200 rows/page, keeps 50-entry REPL command history (`ArrowUp`/`ArrowDown`), caps Console and SQL Trace at 500 entries each, and renders `NULL` cells distinctly (`NULL` or `"" (NULL)` under `:NULLASBLANK`).
- For `REQ-19`, active debug shortcuts never fire inside `.term-xterm`, Settings (`centerView === "settings"`), open menus (`.menu-pop`, `.row-menu`, `.menubar-menus`), or when overridden by non-empty user `keys`/`editorKeys`/`markdownKeys`.

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). Cross-cutting contracts are linked below rather than duplicated.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | `debugDefaultBackend` | `""` (Auto def) | User-only enum; Auto applies only when compatible with target file, else falls back. |
| `KNOB-02` | `debugServerUrl` | `""` (def) | User-only string; validated `https:` or loopback `http:`; clears session token on change. |
| `KNOB-03` | `debugServerAuthMode` | `none` (def) | User-only enum (`none`, `bearer`, `basic`, `header`); clears session token on change. |
| `KNOB-04` | `debugAdapterCommand` | `""` (def) | User-only string; executable path or PATH name for external `dap-stdio` adapter. |
| `KNOB-05` | `debugAdapterArgs` | `[]` (def) | User-only `string[]`; entered comma-separated in Settings UI. |
| `KNOB-06` | `backendChoice` | `null` (Auto def) | Ephemeral panel override (`starlims-http`, `local-sql`, `dap-stdio`); resets on ws switch. |
| `KNOB-07` | `pinnedTarget` | `null` (follow def) | Optional pinned runnable workspace path; clears on delete, unpin, or removed root. |
| `KNOB-08` | `selectedProcedure` | `""` (top-level) | Script procedure from LSP symbols; cold `Ctrl+Shift+F5` runs top-level until selected. |
| `KNOB-09` | `rollback` | `true` (def), `false` | Wraps writes in transaction & rolls back (skipped if SQL manages own `BEGIN`/`COMMIT`). |
| `KNOB-10` | `traceMode` | `true` (def), `false` | Routes `starlims-http` scripts to `/trace-script` vs `/run-script` (scripts only). |
| `KNOB-11` | `stopOnEntry` | `false` (def), `true` | Passes `stopOnEntry` to `dap-stdio` `launch` to pause on first statement. |
| `KNOB-12` | `selectedFixtures` | `null` (all def) | `null` = auto-discover open roots, `[]` = none, `string[]` = explicit; persisted in SQLite. |
| `KNOB-13` | Breakpoint fields | `enabled: true` def | Supports `enabled`, `condition`, `logMessage`; `hitCondition` remains protocol/storage-only. |
| `KNOB-14` | Timeout & row caps | 15s/60s, 1k/500 | `timeoutMs` 1–300s bridge / 0.5–60s SQL; `maxRows` 1–10000 (def 1000 SQL, 500 bridge). |
| `KNOB-15` | Debug shortcuts | `Ctrl+Shift+F5` etc | `Ctrl+Shift+F5` Run, `Ctrl+F9` BP; active `F5`/`F10`/`F11`/`Shift+F11`/`Shift+F5` (rebindable). |
| `CTR-01` | User-only boundary | 5 `debug*` keys | Stripped from workspace/folder files (`USER_ONLY_SETTINGS`); locked in Workspace & Folder UI. |
| `CTR-02` | Bridge URL & HTTP | `https:` / loopback | `validateDebugServerUrl` bans creds/query/hash/ctrl; all bridge fetches use `redirect: "error"`. |
| `CTR-03` | Memory-only secrets | Bound `(url, mode)` | Never written to disk/SQLite/`localStorage`; redacted in errors, output, SQL, results, trace. |
| `CTR-04` | Non-prod fail-closed | Confirm + `/health` | Remote host needs modal confirm; `/health` requires `ok: true`, `production: false`, non-prod env. |
| `CTR-05` | Clean-room boundary | No SSL parser | Zero SSL parser/evaluator and zero private runtime identifiers in public debugger code. |
| `CTR-06` | Local SQL sandbox | `:memory:` SQLite | `trusted_schema=OFF`, `temp_store=MEMORY`, `max_page_count=16384`; blocks unsafe SQL/PRAGMAs. |
| `CTR-07` | Worker isolation | Subprocess + kill | Worker SIGKILL on timeout/stop; single-binary in-process fallback emits explicit warning. |
| `CTR-08` | Path confinement | `ws.inside` + real | Targets, fixtures, breakpoints, and trace/DAP frame paths must resolve inside open roots. |
| `CTR-09` | SQLite `DebugStore` | `debug/<key>.sqlite` | Lazy open, ADR 0052 PRAGMAs, normalized `workspaceId` hash, caps (500 BP/100 W/60 P/100 F). |
| `CTR-10` | Backend RPC & push | 17 methods + event | `debug*` `BackendApi` methods & `debug` event (`state`, `output`, `sql`, `result`, `dbDiff`, `breakpoints`). |
| `CTR-11` | Param coercion | 6 typed kinds | Coerces `string`, finite `number`, `boolean` (`.T.`/`.F.`), `date`, `null`, `json`; rejects invalid. |
| `CTR-12` | 27-theme WCAG AA | >= 4.5:1 contrast | Run button, banners, active subtab/frame, BP tags, and DB diff rows pass all 27 themes. |
| `CTR-13` | Keyboard & ARIA | Tree/tabs/grid/pwd | Roving tabindex in Vars tree, subtabs, Result Grid; `type="password"` for secret prompt. |

**Cross-cutting links:**
- Wire protocols & DAP/Bridge schemas: [DEBUGGER-PROTOCOL.md](../DEBUGGER-PROTOCOL.md), [STARLIMS-DEBUG-BRIDGE.md](../STARLIMS-DEBUG-BRIDGE.md)
- Shared RPC & Settings types: `src/shared/protocol.ts`, `src/shared/settingsSchema.ts`, `src/shared/debugProtocol.ts`
- Multi-root workspace identity, read-only rules, and path routing: [Multi-Root Workspaces](multi-root-workspaces.md) (`REQ-10`, `REQ-16`, `CTR-04`, `CTR-06`)
- SQLite PRAGMA, XDG path, and data-boundary conventions: `.agents/skills/ssl-studio-storage/SKILL.md`, [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md)
- UI precedents, Solid 2.0.3 reactivity, Codicon integrity, and 27-theme WCAG AA rules: `.agents/skills/ssl-studio-ui-standards/SKILL.md`, [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md)

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and error/recovery paths (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | `idle` session | Toolbar/dot hidden | Ready for launch; REPL returns guidance note without crashing. |
| `STATE-02` | `launching` / lock | Run btn disabled | Serializes concurrent launches; clears prior console/SQL/result/diff/watch values. |
| `STATE-03` | `running` | Stop (+Pause DAP) | `runDapMotion` ignores step/continue while running so in-flight stack fetches survive. |
| `STATE-04` | `paused` (DAP) | Highlight + inspect | Reveals top frame (preserving focus), auto-expands non-expensive scopes, refreshes Watches. |
| `STATE-05` | `replaying` (Trace) | Step/slider active | Starts at first non-log BP (else 0), logs logpoints, scrubs via slider, stops cleanly. |
| `STATE-06` | `stopped` | Reap child process | Disconnects/reaps DAP PID on `terminated`/`exited`; keeps output/grid/diff; motion is no-op. |
| `STATE-07` | `failed` | Error banner + dot | Dismiss button resets UI state to `idle`; next launch retries cleanly. |
| `STATE-08` | Hydrate mutation | Merge local edits | Preserves BPs, watches, params, and fixtures edited while SQLite load is in flight. |
| `STATE-09` | Relaunch / Stop | Epoch supersession | Bumps `sessionEpoch`/`launchSeq`; aborts HTTP/SQL worker and kills prior DAP with no orphans. |
| `STATE-10` | DAP BP sync race | Converge BPs | Loops `setBreakpoints` before `configurationDone` so concurrent adds/deletes converge cleanly. |
| `STATE-11` | Workspace / close | Flush & sync | Flushes persisted state before switch/close/saveAs/primary-change; prunes removed roots cleanly. |
| `STATE-12` | Browser host tabs | Multi-tab sync | Broadcasts `debug` events; adopts live session while >=1 tab lives; stops DAP when 0 tabs left. |
| `ERR-01` | Invalid bridge URL | Reject pre-request | Rejects empty, non-HTTPS remote, creds, query, fragment, or control chars; prior setting kept. |
| `ERR-02` | Prod / bad health | Fail closed | Refuses `production !== false`, `ok !== true`, `PROD`/`PRD` env, empty/bad JSON, or HTTP error. |
| `ERR-03` | Auth / 401 / 403 | Redact & clear | Rejects missing/unsafe token; redacts token/password everywhere; clears cached secret on 401/403. |
| `ERR-04` | Bad target/backend | Reject clearly | Blocks `.ssl`/SSL-mode `.ds` on `local-sql`, `.sql` on bridge, binaries, and outside-root paths. |
| `ERR-05` | Unsafe local SQL | Sandbox block | Rejects `ATTACH`, `DETACH`, `VACUUM`, `EXPLAIN <blocked>`, unsafe `PRAGMA`, `load_extension`. |
| `ERR-06` | SQL runtime error | Emit partial SQL | Emits recorded `sqlEvents`, rolls back txn, sets `failed`; warns on unbound `?p?`/`@p` (`NULL`). |
| `ERR-07` | Size / row limit | Reject or truncate | Leaves out fixtures >4 MB, or >16 MB in all; rejects >16 MB body; caps rows (`truncated: true`). |
| `ERR-08` | Timeout / cancel | Kill & abort | SIGKILLs runaway SQL worker & aborts HTTP fetch on timeout/Stop; returns cleanly without hang. |
| `ERR-09` | DAP launch reject | Fail fast & kill | Races init/BP sync against `launch` rejection; kills spawned adapter within seconds. |
| `ERR-10` | DAP crash / exit!=0 | Transition `failed` | Promotes non-zero target `exitCode` or unexpected adapter exit to `failed` and reaps PID. |
| `ERR-11` | `stackTrace` error | Stay `paused` | Logs stderr and enters `paused` with empty frames if adapter alive so Resume/Stop still work. |
| `ERR-12` | Corrupt SQLite DB | Quarantine & heal | Renames corrupt `.sqlite` to `.corrupt-<ts>`, drops WAL/SHM, returns empty, recreates on save. |
| `ERR-13` | Invalid param val | Reject pre-spawn | Rejects non-finite `number`, invalid `boolean`, or bad `json` before spawning DAP or SQLite. |

---

## 5. Design Deltas

Append-only log of changes from the initial design.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-02` | Initial brownfield | — | Drafted from ADR 0055, ADR 0038, protocol docs, and PR #10 code for assurance. |
| `2026-12-02` | Confirmed & Active | Draft & Q1–Q7 | Locked smart Auto fallback, DAP Step Back, logpoints, `@param`, fallback warn, SSL `.ds` err, BUG-1..7. |
| `2026-12-02` | Pass 1 QA ratchets | Pass 1 findings | Ratcheted D1–D7: `.ds` pins, key migrate, stop, BP/stack labels, narrow CSS, Solid updaters. |
| `2026-12-02` | Pass 2 QA ratchets | Pass 2 findings | Ratcheted P2-D1..D4: hydrate key migrate, `bpPendingCount`, DB root prune, `.ds` cache hooks. |
| `2026-12-02` | Pass 3 QA ratchet | `P3-D1` race | Guarded `syncLiveMutation` & folder removal against concurrent switch/close/dispose. |
| `2026-12-05` | Cycle 2 QA ratchets | `C2-D1..12, P2-D1..3` | All-root Primary, .ds SSL/NULLASBLANK, EPIPE, store/rename/params, F-keys, gutter & flex CSS. |
| `2026-12-08` | Cycle 3 QA ratchets | `C3-D1..8, P2-D1..2` | Cross-URL/token auth, reset modals/params, redaction, Win/UNC paths, rename/tab sync & real tests. |
| `2026-12-23` | No bridge set | Text only | The notice has `Set it`, which opens the setting. |
| `2026-12-27` | Line moved elsewhere | Breakpoint was gone | Each goes with its line. Where that was deleted it stays at the place. |
| `2026-12-27` | Script behind a tab | Stayed at a number | Breakpoints are held in the open text, not in an editor, and go with their lines there too. |
| `2026-12-27` | Undo and Redo | Lost, or elsewhere | Each is where it was in that text. One that went with a deleted line comes back with it. |
| `2026-12-27` | Closed unsaved | Lines went with it | Breakpoints are at the lines of the file again. |
| `2026-12-27` | Breakpoints | By place | A line is known by what it says when lines change place (`REQ-14`). |
| `2026-12-27` | Rename, then Undo | One line off | Breakpoints are with their lines, those of deleted lines too. |
| `2026-12-27` | Tables of a run | `database/` only | Every `.sql` of the schema folders; what they make decides the order (ADR 0113, `REQ-05`). |
| `2026-12-27` | SQL not for SQLite | Ended the run | It is left out, and one line in the console names the file and why. |
| `2026-12-27` | A failed run | In the bar all day | "Failed" goes from the status bar when somebody goes on working (`REQ-21`). |
| `2026-12-27` | Table in two files | Empty, or twice | One file makes it: the one that leaves rows, `database` first. The same INSERT runs once (REQ-05). |
| `2026-12-27` | Body of a procedure | Run on the tables | It is not run, nor is that of a package or a block. SQLite's own triggers work (REQ-05). |
| `2026-12-27` | Large schema folder | 700 files: too long | 1,000 files take about 0.2 s. A file over 4 MB is named as not read (ERR-07). |
| `2026-12-27` | BEGIN TRANSACTION | Hid the next table | Without a semicolon after it, too, it is a statement of its own. |
| `2026-12-27` | SQL Fixtures | Listed every file | With a debug adapter only those it is given. Two of one name show where they lie (REQ-16). |
| `2026-12-28` | What is in front | An empty grid | DB Diff after a run that only writes, the console after one that fails (`REQ-18`). |
| `2026-12-28` | Empty grid | Changed nothing | It names SQL Trace where a statement counted rows and DB Diff shows none (`REQ-18`). |
| `2026-12-28` | DB Diff, big table | Nothing changed | It says of which tables only the first 5,000 rows are compared (`REQ-18`). |
| `2026-12-28` | Stop | Keyboard on nothing | The button that starts the run again has the keyboard (`REQ-16`). |
| `2027-01-02` | Run behind typing | By the old text | It waits for the list of procedures of the text as it is (`REQ-16`). |

---

## 6. Verification & Traceability

Default-FAIL traceability matrix. Status becomes `PASS` only after observed test execution and independent `qa-evaluator` verification.

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, live-ui` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-02` | `PASS` | `unit, contract` | `test/debugAssurance.test.ts`, `test/sqlDataSource.test.ts` |
| `REQ-03` | `PASS` | `unit, contract` | `test/debugAssurance.test.ts`, `test/sqlDataSource.test.ts` |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-05` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-06` | `PASS` | `unit, pairwise` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-07` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-08` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-09` | `PASS` | `unit, contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-10` | `PASS` | `unit, contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-11` | `PASS` | `unit, live-ui` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-12` | `PASS` | `unit, contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-13` | `PASS` | `unit, contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-14` | `PASS` | `unit, live-ui` | `test/debugViewAssurance.test.ts`, `test/lineMoves.test.ts`, `test/debugUiAndContrast.test.ts` |
| `REQ-15` | `PASS` | `unit, state-machine` | `test/debugViewAssurance.test.ts`, `test/debugUiAndContrast.test.ts` |
| `REQ-16` | `PASS` | `unit, live-ui` | `test/debugViewAssurance.test.ts`, `test/debugUiAndContrast.test.ts` |
| `REQ-17` | `PASS` | `unit, live-ui` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-18` | `PASS` | `unit, live-ui` | `test/debugViewAssurance.test.ts`, `test/debugUiAndContrast.test.ts` |
| `REQ-19` | `PASS` | `unit, live-ui` | `test/debugViewAssurance.test.ts`, `test/debugUiAndContrast.test.ts` |
| `REQ-20` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `REQ-21` | `PASS` | `unit, live-ui` | `test/debugViewAssurance.test.ts`, `test/debugUiAndContrast.test.ts` |
| `REQ-22` | `PASS` | `unit, live-ui` | `test/debugViewAssurance.test.ts`, `test/debugUiAndContrast.test.ts` |
| `REQ-23` | `PASS` | `unit` | `test/debugViewAssurance.test.ts` (dirty buffer save/source rules) |
| `REQ-24` | `PASS` | `unit, live-ui` | `test/debugAssurance.test.ts`, `test/debugViewAssurance.test.ts` |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/debugAssurance.test.ts`, `test/debugViewAssurance.test.ts` |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `KNOB-03` | `PASS` | `pairwise, live-ui` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `KNOB-04` | `PASS` | `pairwise, live-ui` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `KNOB-05` | `PASS` | `pairwise` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `KNOB-06` | `PASS` | `pairwise, live-ui` | `test/debugViewAssurance.test.ts` |
| `KNOB-07` | `PASS` | `unit, live-ui` | `test/debugViewAssurance.test.ts` |
| `KNOB-08` | `PASS` | `unit, live-ui` | `test/debugViewAssurance.test.ts` |
| `KNOB-09` | `PASS` | `pairwise` | `test/debugAssurance.test.ts` (21-row pairwise matrix) |
| `KNOB-10` | `PASS` | `pairwise` | `test/debugAssurance.test.ts` (21-row pairwise matrix) |
| `KNOB-11` | `PASS` | `pairwise` | `test/debugAssurance.test.ts` (21-row pairwise matrix) |
| `KNOB-12` | `PASS` | `pairwise` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `KNOB-13` | `PASS` | `pairwise, live-ui` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `KNOB-14` | `PASS` | `pairwise` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `KNOB-15` | `PASS` | `unit, live-ui` | `test/debugViewAssurance.test.ts`, `test/debugUiAndContrast.test.ts` |
| `CTR-01` | `PASS` | `contract` | `test/debugAssurance.test.ts`, `test/debugViewAssurance.test.ts` |
| `CTR-02` | `PASS` | `contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `CTR-03` | `PASS` | `contract` | `test/debugAssurance.test.ts`, `test/debugViewAssurance.test.ts` |
| `CTR-04` | `PASS` | `contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `CTR-05` | `PASS` | `contract` | `test/debugViewAssurance.test.ts`, `test/debugUiAndContrast.test.ts` |
| `CTR-06` | `PASS` | `contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `CTR-07` | `PASS` | `contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `CTR-08` | `PASS` | `contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `CTR-09` | `PASS` | `contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `CTR-10` | `PASS` | `contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `CTR-11` | `PASS` | `contract` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `CTR-12` | `PASS` | `contract, live-ui` | `test/debugViewAssurance.test.ts`, `test/debugUiAndContrast.test.ts` |
| `CTR-13` | `PASS` | `contract, live-ui` | `test/debugViewAssurance.test.ts`, `test/debugUiAndContrast.test.ts` |
| `STATE-01` | `PASS` | `state-machine` | `test/debugAssurance.test.ts` (36-step seeded state machine) |
| `STATE-02` | `PASS` | `state-machine` | `test/debugViewAssurance.test.ts` (`launchPending` lock & clear) |
| `STATE-03` | `PASS` | `state-machine` | `test/debugAssurance.test.ts` (running phase & motion guards) |
| `STATE-04` | `PASS` | `state-machine` | `test/debugAssurance.test.ts`, `test/debugViewAssurance.test.ts` |
| `STATE-05` | `PASS` | `state-machine` | `test/debugAssurance.test.ts` (Trace Replay & logpoints) |
| `STATE-06` | `PASS` | `state-machine` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `STATE-07` | `PASS` | `state-machine` | `test/debugAssurance.test.ts`, `test/debugViewAssurance.test.ts` |
| `STATE-08` | `PASS` | `state-machine` | `test/debugViewAssurance.test.ts` (hydration race merge) |
| `STATE-09` | `PASS` | `state-machine` | `test/debugAssurance.test.ts` (relaunch/stop epoch supersession) |
| `STATE-10` | `PASS` | `state-machine` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `STATE-11` | `PASS` | `state-machine` | `test/debugAssurance.test.ts`, `test/debugViewAssurance.test.ts` |
| `STATE-12` | `PASS` | `state-machine` | `test/debugViewAssurance.test.ts` (web host last-tab disconnect) |
| `ERR-01` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-02` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-03` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugViewAssurance.test.ts` |
| `ERR-04` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-05` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-06` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-07` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-08` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-09` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-10` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-11` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-12` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |
| `ERR-13` | `PASS` | `unit` | `test/debugAssurance.test.ts`, `test/debugBackend.test.ts` |

---

## 7. Open Questions & Ambiguities

- None. All Phase 1 questions (Q1–Q7) were confirmed by the user on 2026-12-02 and incorporated into Sections 1–4 above.
