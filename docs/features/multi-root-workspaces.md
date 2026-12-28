# Feature: Multi-Root Workspaces

- **Status:** `Active`
- **Area:** `src/shared/workspaceFile.ts`, `src/bun/workspaceCollection.ts`, `src/bun/backend.ts`, `src/bun/settings.ts`, `src/bun/index.ts`, `src/view/`
- **Last Verified:** `2026-12-08`
- **Related Docs:** [ADR 0056](../adr/0056-multi-root-workspaces.md), [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0003](../adr/0003-the-language-server-owns-ssl.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0022](../adr/0022-source-control-is-the-users-own-git.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0042](../adr/0042-closing-keeps-unsaved-work-and-asks-nothing.md), [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md), [ADR 0053](../adr/0053-settings-editor-and-agent-customizations.md), [ADR 0055](../adr/0055-pluggable-debugger-and-data-source-runner.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers often work in an active project repository while referencing shared libraries, baseline/OOB script exports, or legacy modules in separate folders. Multi-Root Workspaces lets multiple folders stay open together for cross-folder LSP navigation, Call Graph, Search, Quick Open, Debugging, and Agent context while designating one **Primary** folder to own project governance (`project.toml`, Docs, Tickets, Specs, Plans, Schema, catalogs, and Agent Customizations) and letting any folder (including Primary) be locked **Read-Only** against accidental mutations. Desktop builds also support independent windows via `File → New Window`.

**Non-goals (explicitly out of scope):**
- Replicating VS Code workspace extensions, remote SSH/WSL folders, or task-runner schemas (unknown `.code-workspace` keys are preserved verbatim on round-trip, not executed).
- Distributing project governance (`project.toml`, Tickets, Specs, Schema, catalogs, or Agent Customizations) across multiple roots; governance stays single-owner in the Primary folder.
- Modifying OS filesystem permissions (`chmod`/`attrib`); Read-Only is an IDE-enforced lock that leaves files untouched on disk.
- Per-tab isolated backends in the browser host (browser tabs share one host backend and reconcile cleanly on `workspaceChanged`).
- Fetching, pulling or pushing all repositories at once; each repository has its own button (ADR 0022).

---

## 2. Current Behavior

Observable, testable requirements backed by ADR 0056, ADR 0032, and confirmed user decisions.

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Open workspace file | Menu, Welcome, CLI | Loads `.ssl-workspace` or `.code-workspace` folders, flags, and settings; notices missing roots. |
| `REQ-02` | Multi-folder CLI | Multi-path CLI arg | Opens untitled multi-root workspace with first folder Primary (`start`/`web`). |
| `REQ-03` | Live folder edits | Add, remove, order | Updates open folders in place without dropping unrelated tabs, terminals, or sessions. |
| `REQ-04` | Primary ownership | Multi-root open | Exactly one Primary folder owns `project.toml`, Docs, catalogs, Customizations, and default cwd. |
| `REQ-05` | Save workspace as | `Save Workspace As` | Writes `.ssl-workspace` with relative paths, flags, and safe settings; adds to Recent list. |
| `REQ-06` | Close workspace | `Close Workspace` | Keeps unsaved buffers, disposes watchers/LSP/Git/History/terminals/debug, shows Welcome. |
| `REQ-07` | Explorer roots | 2+ folders open | Shows collapsible root rows with `Primary`/`Read-only` badges, root menu, and cross-root copy. |
| `REQ-08` | Tabs & read-only UI | Open file in root | Disambiguates duplicate basenames; shows lock icon, folio/status unlock pill, and window title. |
| `REQ-09` | Read-only editing | Edit RO file | Blocks typing, save, format, region wrap, LSP rename, drop, EOL/indent, and Review accept. |
| `REQ-10` | Read-only read/copy | Inspect RO file | Reading, searching, diffs/history/blame, breakpoints, Agent attach, and copy-out stay allowed. |
| `REQ-11` | Multi-root LSP | Open or edit roots | Initializes `starlims-lsp` with all `workspaceFolders` (Primary first) and scoped SSL config. |
| `REQ-12` | Multi-repo Git | Source Control open | Discovers per-folder repos, stacks collapsible sections, and locks repos touching RO folders. |
| `REQ-13` | Multi-root Search | Find / Replace | Searches all roots deduplicated by `fileKey`; Replace skips read-only files and reports count. |
| `REQ-14` | Per-folder History | Save / History tab | Keeps `<rootKey>.sqlite` per folder; RO files allow diff/scrub, block checkpoint/delete/clear. |
| `REQ-15` | Multi-root Unsaved | Leave / reopen ws | Keeps and restores unsaved dirty files per owning folder and untitled drafts under Primary. |
| `REQ-16` | Multi-root Debug | Debug / breakpoints | Breakpoints, launches, fixtures, frame reveals, and `DebugStateStore` span all open roots. |
| `REQ-17` | 3-tier Settings | Settings UI / API | Merges User, Primary `project.toml`, Workspace, and active Folder. The layout is no setting (0083). |
| `REQ-18` | Multi-window host | `New Window` cmd | Desktop spawns independent window with cascaded frame; browser tab shares backend cleanly. |
| `REQ-19` | Pickers & browser | Quick Open / browse | Lists files/symbols across all roots with `<folder>/` paths, root pills, and read-only icons. |
| `REQ-20` | Terminal per root | Terminal `+` menu | Defaults cwd to Primary; offers `New Terminal in <folder>` per root in multi-root. |
| `REQ-21` | Primary RO surfaces | Lock Primary root | Disables Docs/Health/Customizations/Style Profile/Tidy/palette writes while reads stay open. |
| `REQ-22` | Multi-root Agent | Attach / Review | Attaches files from any root using `<folder>/` labels; blocks Review accept/Tidy on RO targets. |
| `REQ-23` | One window a folder | Open, second start | A folder open in a window is not opened in another; that window comes to the front (ADR 0072). |

**Behavioral details:**
- For `REQ-01` and `REQ-05`, Welcome, `File → Open Recent`, and Command Palette `Open Recent` render saved workspace files as `<stem> (Workspace)` with a workspace badge/icon and open them via `openWorkspaceFile`. In browser host (`!inApp`), `Save Workspace As…` defaults inside a writable open folder and Explorer's Add Folder actions prompt for a path.
- For `REQ-04`, Agent Customizations (`AGENTS.md`, `.agents/skills`, `.ssl-studio/mcp.json`) are Primary-only, while `AgentThreadsStore` is keyed by workspace identity (`ws.id`).
- For `REQ-09`, read-only locks apply across Monaco code editor (including `Wrap in region…` and programmatic templates/snippets), CodeMirror Markdown Live/Read editor, Document Outline, CSV/TSV TableView, SSL BlocksView, PlanView, MarkdownInspector, project doc refactors, and reactive ReviewView; unlock pills target the enclosing read-only root (`readOnlyFolderForPath`) for nested folders.
- For `REQ-11`, cross-file `textDocument/rename` aborts if any edit touches a read-only folder, and `session.sslSettingsForUri` serves each folder's merged SSL settings on `workspace/configuration`.
- For `REQ-12`, each writable repository in Source Control has an independent commit message draft, Sparkle draft action, Commit button, branch switcher pill, and hover Stash action; Command Palette `Git: Switch Branch` and `Git: Stash` open a repository QuickPick when multiple repositories exist and honor shared-repo `readOnly` locks. A locked repository can be fetched, and after a question pulled forward (`--ff-only`) or switched to a branch, tag or commit; everything that would write something of one's own to it stays refused ([ADR 0117](../adr/0117-a-locked-folder-takes-in-what-others-have-made.md)).
- For `REQ-17`, Folder-scope settings apply dynamically to the active file's owning folder without leaking into global settings, Settings supports `@folder` filtering and Folder scope override notes, untitled multi-root `Folder (Primary)` reflects shared Primary `.ssl-studio/settings.json`. Where the panels stand is kept on this computer, read-only or not (ADR 0083).

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). Cross-cutting contracts are linked below rather than duplicated.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | `folders[].primary` | `bool` (idx 0 def) | At most one active; setting `true` clears prior Primary; persists in file. |
| `KNOB-02` | `folders[].readOnly` | `false` (def), `true` | Locks any folder (incl. Primary); prompts before locking dirty files. |
| `KNOB-03` | `folders[].name` | Folder basename def | Display alias in Explorer, tabs, Git, Search, QuickPick; no disk rename. |
| `KNOB-04` | Folder order | Add order (def) | Reorderable via Manage Folders/API; sets Explorer & Search order. |
| `KNOB-05` | Settings scope tab | `user` def, `ws`/`dir` | `Folder` tab, `@folder` filter, and folder selector appear in multi-root. |
| `KNOB-06` | Git repo filter | `all` def, subset | Click filters 1 repo; Ctrl/Cmd+Click multi-selects; resets to all. |
| `KNOB-07` | `git.reposOpen` | `true` def, `false` | Persists Source Control Repositories accordion state in storage. |
| `KNOB-08` | `new-window` key | `ctrl+shift+n` def | Bound in `commands.ts`; User `keys` overrideable; the app only, a browser says so. |
| `CTR-01` | Workspace JSONC | `.ssl`/`.code-ws` | Object with `folders[]`, optional `settings`; preserves extras; strips proto. |
| `CTR-02` | Path routing | Longest prefix | Nested roots route to most specific root; `holdsRoot` protects all roots. |
| `CTR-03` | Fail-closed RO | Any RO ancestor | Realpath check denies writes if ANY enclosing root is read-only. |
| `CTR-04` | Settings boundary | `USER_ONLY` strip | Strips executable/server/key keys from workspace & folder files (ADR 0053). |
| `CTR-05` | Backend RPC API | `BackendApi`+event | Multi-root folder/workspace/gitRepos/scoped-settings methods & `workspaceChanged`. |
| `CTR-06` | Workspace identity | `workspaceFile`/root | `workspace.id` keys tabs, views, Explorer, recent, Agent threads, and Debug DB. |
| `CTR-07` | Shared-repo lock | `repoTop` dedup | Merges folders sharing one `.git`; any RO folder or nested RO locks whole repo. |
| `CTR-08` | LSP init & config | `workspaceFolders` | Primary at index 0; `sslSettingsForUri` serves per-folder `workspace/configuration`. |
| `CTR-09` | WCAG AA contrast | >= 4.5:1 all 27 | Workspace badges, RO pills/banners, repo headers, root pills pass all 27 themes. |
| `CTR-10` | File menu budget | <= 17 top rows | Workspace commands nested in `File → Workspace`; `New Window` in `File`. |

**Cross-cutting links:**
- Shared IPC protocol & `Workspace` / `WorkspaceFolder` / `WorkspaceGitRepo` types: `src/shared/protocol.ts`
- Pure workspace file schema & path routing: `src/shared/workspaceFile.ts`
- Global settings schema, `USER_ONLY_SETTINGS`, and Agent Customizations trust model: [ADR 0053](../adr/0053-settings-editor-and-agent-customizations.md), `src/shared/settingsSchema.ts`
- Per-workspace SQLite storage & local history PRAGMA/retention rules: [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md)
- Unsaved buffer crash recovery without close prompts: [ADR 0042](../adr/0042-closing-keeps-unsaved-work-and-asks-nothing.md)
- Design precedents, menus, and 27-theme WCAG AA contrast standard: [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), `.agents/skills/ssl-studio-ui-standards/SKILL.md`

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and error/recovery paths (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | Single-root mode | Flat Explorer/Git | No root rows, no Folder settings tab, no `<folder>/` path prefix. |
| `STATE-02` | Untitled multi-root | `<Primary> (Ws)` | Settings go to Primary; not in the Recent list, but Primary brings its added folders back. |
| `STATE-03` | File-backed multi | Saved `.ssl-ws` | Title is file stem; folder/settings edits auto-persist when file writable. |
| `STATE-04` | Lock dirty folder | Confirm modal | Offers `Save & Lock` or `Discard & Lock`; Cancel leaves folder writable. |
| `STATE-05` | Remove dirty root | Confirm modal | Prompts for exclusive dirty files; auto-closes clean tabs from removed root. |
| `STATE-06` | Primary switched | In-place update | Transfers Primary; reloads Docs/project/settings; notifies Agent & restarts LSP. |
| `STATE-07` | Nested roots open | Deduplicated | Skips redundant child watcher & duplicate walk/search hits; RO ancestor locks all. |
| `STATE-08` | Multi-window quit | Coordinated quit | `before-quit` waits for all dirty windows then completes app quit cleanly. |
| `STATE-09` | `workspaceChanged` | Clean tab sync | Live edits sync in place; remote switch/close disposes stale docs & resets state. |
| `STATE-10` | Cross-root move | Serialized move | Cross-root rename/copy serialize via `held()`, handle `EXDEV`, migrate full history (or seed). |
| `ERR-01` | Invalid ws JSONC | Throw parse error | Rejects non-object/missing/empty `folders` or non-file; prior workspace kept. |
| `ERR-02` | Missing ws folders | Skip with notice | Loads remaining valid folders; throws if zero folders exist on disk. |
| `ERR-03` | Duplicate folder | Reject add | Deduplicates by path & `realRoot`; throws `"already in this workspace"`. |
| `ERR-04` | Remove sole root | Reject removal | Throws `"Cannot remove the only folder..."`; directs user to Close Workspace. |
| `ERR-05` | RO write / bypass | Fail closed | Blocks direct, nested-ancestor, symlink, and shared-repo writes with lock error. |
| `ERR-06` | Root rename/trash | Reject mutation | `holdsRoot` blocks renaming, moving, discarding, or trashing any root/ancestor. |
| `ERR-07` | Corrupt settings | Report & preserve | Surfaces parse problem notice; refuses to overwrite broken file on save. |
| `ERR-08` | Save-as / pop-up | Validate & notify | Rejects invalid filename, missing dir, or RO target; notifies blocked pop-up. |
| `ERR-09` | RO ws file edits | Refuse or unlock | Locking/unlocking ws-file folder persists; other edits refuse while file is RO. |
| `ERR-10` | Folder elsewhere | Refuse and say | Folder, lock and first folder stay as they were; an unanswering window is named. |

---

## 5. Design Deltas

Append-only log of changes from the initial design.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-01` | Initial brownfield | — | Drafted from ADR 0056 and PR #11 (`9acec67..6982570`) for assurance. |
| `2026-12-01` | Confirmed decisions | Draft & Q1–Q8 | Locked fail-closed RO, RO ws-file refusal, Folder settings/LSP, and fixes. |
| `2026-12-01` | QA ratchets & PASS | D1–D10, N1–N4 | Ratcheted 14 QA defects (RO guards, nested unlock, Settings, Explorer, rollback); Pass 3 PASS. |
| `2026-12-01` | JSON-RPC null guard | `options = {}` | Trim trailing `undefined` RPC args and guard `null` options in `WorkspaceCollection`. |
| `2026-12-03` | Cross-root history | Seed-only `STATE-10` | Migrate full SQLite history (files & folders, pins/labels) across roots on rename (`Q3`). |
| `2026-12-05` | Cycle 2 QA ratchets | C2 D1–D11, N1–N2 | Reset reason, Welcome RO, search/RO, Debug SQL, queue, Solid 2, pre-prompt RO & clean CI shims. |
| `2026-12-08` | Cycle 3 QA ratchets | C3-1..10, P2..P3 | Same-Primary resets, mutation/picker races, external openFile, Git/unsaved, UNC, corrupt save. |
| `2026-12-23` | One window a folder | One window assumed | A second window wrote over the first one's unsaved text (ADR 0072). |
| `2026-12-25` | Layout | Workspace setting | It is kept on this computer for each workspace, also a read-only one (ADR 0083). |
| `2026-12-26` | Added folders | Forgotten | A folder brings back the ones that were added to it, until they are taken out (ADR 0093). |
| `2026-12-26` | Folder not reached | Forgotten | It is kept until it is back; saving a workspace file forgets only what the file has. |
| `2026-12-27` | Read-only panels | A box in five panels | One line with a lock, and what is off there as its hint (ADR 0102). |
| `2026-12-27` | Lock, alone | Gone when closed | A folder by itself is locked, and has its name, when it is opened again (ADR 0105). |
| `2026-12-27` | New window, browser | A second tab | The browser has one window, and it says so. The app opens more. |

---

## 6. Verification & Traceability

Default-FAIL traceability matrix. Status becomes `PASS` only after observed test execution and independent `qa-evaluator` verification.

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `REQ-02` | `PASS` | `unit` | `test/multiRootAssurance.test.ts` |
| `REQ-03` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts` |
| `REQ-05` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `REQ-06` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `REQ-07` | `PASS` | `unit, live-ui` | `test/multiRootViewAssurance.test.ts`, `test/multiRootUi.test.ts` |
| `REQ-08` | `PASS` | `unit, live-ui` | `test/multiRootViewAssurance.test.ts`, `test/multiRootUi.test.ts` |
| `REQ-09` | `PASS` | `unit, live-ui` | `test/multiRootViewAssurance.test.ts`, `test/multiRootUi.test.ts` |
| `REQ-10` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `REQ-11` | `PASS` | `unit, contract` | `test/multiRootViewAssurance.test.ts` |
| `REQ-12` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `REQ-13` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `REQ-14` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `REQ-15` | `PASS` | `unit` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `REQ-16` | `PASS` | `unit, contract` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `REQ-17` | `PASS` | `pairwise, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootViewAssurance.test.ts` |
| `REQ-18` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootViewAssurance.test.ts` |
| `REQ-19` | `PASS` | `unit, live-ui` | `test/multiRootViewAssurance.test.ts` |
| `REQ-20` | `PASS` | `unit, live-ui` | `test/multiRootViewAssurance.test.ts` |
| `REQ-21` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootViewAssurance.test.ts` |
| `REQ-22` | `PASS` | `unit, live-ui` | `test/multiRootViewAssurance.test.ts` |
| `REQ-23` | `PASS` | `unit, live-ui` | `test/oneWindow.test.ts` |
| `KNOB-01` | `PASS` | `pairwise` | `test/multiRootAssurance.test.ts` |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/multiRootAssurance.test.ts` |
| `KNOB-03` | `PASS` | `pairwise` | `test/multiRootAssurance.test.ts` |
| `KNOB-04` | `PASS` | `pairwise` | `test/multiRootAssurance.test.ts` |
| `KNOB-05` | `PASS` | `pairwise, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootViewAssurance.test.ts` |
| `KNOB-06` | `PASS` | `unit, live-ui` | `test/multiRootViewAssurance.test.ts` |
| `KNOB-07` | `PASS` | `unit, live-ui` | `test/multiRootViewAssurance.test.ts` |
| `KNOB-08` | `PASS` | `unit` | `test/multiRootViewAssurance.test.ts` |
| `CTR-01` | `PASS` | `contract` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `CTR-02` | `PASS` | `contract` | `test/multiRootAssurance.test.ts`, `test/multiRootViewAssurance.test.ts` |
| `CTR-03` | `PASS` | `contract` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `CTR-04` | `PASS` | `contract` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `CTR-05` | `PASS` | `contract` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `CTR-06` | `PASS` | `contract` | `test/multiRootAssurance.test.ts`, `test/multiRootUi.test.ts` |
| `CTR-07` | `PASS` | `contract` | `test/multiRootAssurance.test.ts`, `test/multiRootBackend.test.ts` |
| `CTR-08` | `PASS` | `contract` | `test/multiRootViewAssurance.test.ts` |
| `CTR-09` | `PASS` | `contract` | `test/multiRootViewAssurance.test.ts`, `test/multiRootUi.test.ts` |
| `CTR-10` | `PASS` | `contract` | `test/multiRootViewAssurance.test.ts`, `test/multiRootUi.test.ts` |
| `STATE-01` | `PASS` | `state-machine` | `test/multiRootAssurance.test.ts` |
| `STATE-02` | `PASS` | `state-machine` | `test/multiRootAssurance.test.ts` |
| `STATE-03` | `PASS` | `state-machine` | `test/multiRootAssurance.test.ts` |
| `STATE-04` | `PASS` | `state-machine` | `test/multiRootViewAssurance.test.ts` |
| `STATE-05` | `PASS` | `state-machine` | `test/multiRootViewAssurance.test.ts` |
| `STATE-06` | `PASS` | `state-machine` | `test/multiRootAssurance.test.ts` |
| `STATE-07` | `PASS` | `state-machine` | `test/multiRootAssurance.test.ts` |
| `STATE-08` | `PASS` | `state-machine` | `test/multiRootAssurance.test.ts` |
| `STATE-09` | `PASS` | `state-machine` | `test/multiRootViewAssurance.test.ts` |
| `STATE-10` | `PASS` | `state-machine` | `test/multiRootAssurance.test.ts` |
| `ERR-01` | `PASS` | `unit` | `test/multiRootAssurance.test.ts` |
| `ERR-02` | `PASS` | `unit` | `test/multiRootAssurance.test.ts` |
| `ERR-03` | `PASS` | `unit` | `test/multiRootAssurance.test.ts` |
| `ERR-04` | `PASS` | `unit` | `test/multiRootAssurance.test.ts` |
| `ERR-05` | `PASS` | `unit, contract` | `test/multiRootAssurance.test.ts` |
| `ERR-06` | `PASS` | `unit` | `test/multiRootAssurance.test.ts` |
| `ERR-07` | `PASS` | `unit` | `test/multiRootAssurance.test.ts` |
| `ERR-08` | `PASS` | `unit, live-ui` | `test/multiRootAssurance.test.ts`, `test/multiRootViewAssurance.test.ts` |
| `ERR-09` | `PASS` | `unit` | `test/multiRootAssurance.test.ts` |
| `ERR-10` | `PASS` | `unit` | `test/oneWindow.test.ts`, `test/multiRootViewAssurance.test.ts` |

---

## 7. Open Questions & Ambiguities

- None. All Phase 1 questions (Q1–Q8) were confirmed by the user on 2026-12-01 and incorporated into Sections 1–4 above.
