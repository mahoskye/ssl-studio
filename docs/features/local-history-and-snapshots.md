# Feature: Local History & Snapshots

- **Status:** `Active`
- **Area:** `src/bun/history.ts`, `src/bun/backend.ts` (`history*`, `snapshot`, write/rename/discard/replace/import hooks), `src/shared/protocol.ts` (`Snapshot`, `SnapshotSource`, `HistoryStats`, `BackendApi`), `src/view/panels/{History,historyTimeline}.*`, `src/view/projectDocs.ts` (`syncImportedBuffer`), `src/view/settings/StorageLimitsSection.tsx`, `src/view/style.css` (`.history-*`)
- **Last Verified:** `2026-12-13`
- **Related Docs:** [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0021](../adr/0021-what-the-shell-does-to-files-it-does-without-loss.md), [ADR 0022](../adr/0022-source-control-is-the-users-own-git.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0042](../adr/0042-closing-keeps-unsaved-work-and-asks-nothing.md), [ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md), [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [Storage Skill](../../.agents/skills/ssl-studio-storage/SKILL.md), [Testing Skill](../../.agents/skills/ssl-studio-testing-and-git/SKILL.md), [Multi-Root Workspaces](multi-root-workspaces.md), [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md), [Explorer & Workspace Files](explorer-and-workspace-files.md), [Source Control & Review](source-control-and-review.md), [Search & Replace](search-and-replace.md), [Settings, Themes & Customizations](settings-themes-and-customizations.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers save, format, refactor, discard,
restore, and overwrite SSL scripts, SQL queries, Markdown documents, CSV
registries, and plans outside or between Git commits. Local History keeps a
compact, per-workspace SQLite timeline of gzipped, content-addressed file
snapshots outside the workspace — unified with per-file Git commits in a
VS Code-aligned Timeline panel with checkpoints, filtering, storage metrics,
and live Time-Travel Scrubbing inside `ReviewView` — so work is never lost
without a way back (ADRs 0009, 0021, 0022, 0050, 0052, 0056).

**Non-goals (explicitly out of scope):**
- Replacing Git or syncing snapshots to a remote repository; local history is
  strictly machine-local under XDG/AppData data storage (ADR 0052).
- Storing crash-recovery unsaved buffers (hot exit), which stay as atomic JSON
  files under `~/.local/state/ssl-studio/unsaved/` (ADR 0042; cross-linked to
  [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)).
- Snapshotting binary files, images, or untitled unsaved tabs that have no
  workspace path.
- User-configurable retention knobs in `Settings` JSON; retention limits stay
  fixed ADR 0052 constants in Wave 2 (`Q5b`).
- Owning `ReviewView` diff rendering, `reviewFlow`, Git log execution, Search
  replace planning, or house-style `limits.historyEntries` (SSL file-header
  changelog counts), which are owned by and cross-linked to sibling specs below.
- Storing workspace source-of-truth files or secrets/credentials inside SQLite
  (ADR 0002; `AGENTS.md`).

---

## 2. Current Behavior

Observable, testable requirements backed by ADRs `0009`, `0010`, `0021`, `0022`,
`0032`, `0042`, `0050`, `0052`, `0056`, `.agents/skills/ssl-studio-storage/SKILL.md`,
and confirmed product decisions (`Q1`–`Q5`).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Auto save snapshot | `backend.write` | Records `save` snapshot if `<=2 MiB` & changed; write still succeeds w/ 1-time notice on IO fail. |
| `REQ-02` | Mandatory keep copy | Discard/Rep/Import | `keep()` bypasses `2 MiB` cap (`discard`/`replace`/`import`/`restore`); fail-closed where required. |
| `REQ-03` | Dedup & gzip blobs | Any write | Content-addressed SHA-256 `blobs` reused across edits/files; gzipped (`>=128 B` & smaller). |
| `REQ-04` | Line-delta summary | Snapshot write | Computes `+N −M` vs predecessor (LCS `<=250k`, multiset fallback, `<=512 KiB`, ignores EOL-only). |
| `REQ-05` | Manual checkpoints | Bookmark / RPC | Pins & labels (`<=120` chars) current text; promotes identical newest snap in-place. |
| `REQ-06` | Labels & pin toggle | Row hover / menu | Edits label (auto-pins non-empty label) & toggles `pinned`; pinned resist auto-prune & def clear. |
| `REQ-07` | Retention & budgets | Snapshot write | Enforces 100 normal, 5 large, 90d real-epoch TTL, 128 MiB budget, orphan GC & incremental vacuum. |
| `REQ-08` | Rename migration | `backend.rename` | Same-root and cross-root file/folder renames migrate full history (blobs/pins/labels) or seed. |
| `REQ-10` | Unified timeline | Open ws file | Interleaves local snapshots & `<=50` Git commits newest-first w/ seq tie-break, grouped by day. |
| `REQ-11` | Header funnel filter | Funnel menu / chip | Filters All, Local, Git, Pinned & all 6 sources (incl. `Before Restore`) w/ counts & chip (0050). |
| `REQ-12` | Diff & undo restore | Click / Enter row | A snapshot vs Current, a commit vs its parent; Restore is 1 undoable edit, keeps a snapshot. |
| `REQ-13` | Arbitrary compare | Row menu / Base | Supports Compare w/ Previous, Commit diff, and Base-active click/Enter compare w/ seq tie-break. |
| `REQ-14` | Time-travel scrub | Slider / Prev/Next | Scrubs oldest->Current (`45ms` debounce) in `Step` or `vs Current`; respects `openReview` & `Exit`. |
| `REQ-15` | Confirmed delete | Delete / Clear | Single delete & file/workspace clear confirm via `choose()` w/ safe default; keeps pinned by def. |
| `REQ-16` | Storage footprint | `…` menu / Settings | Displays per-file & workspace counts, compressed size & `% saved`; Settings offers Clear Unpinned. |
| `REQ-17` | Multi-root & RO | 2+ roots / RO dir | Per-folder `<rootKey>.sqlite`; RO allows read/diff/scrub/stats & blocks checkpoint/label/del/clear. |
| `REQ-18` | Live sync & refresh | Save / Clear / btn | `historyChanged` (file or `""` ws clear) & folder changes reload Timeline & stats; Refresh resets. |

**Behavioral details:**
- For `REQ-01`, `backend.api.write()` runs inside `ws.alone(full, ...)` so the
  atomic disk write and `keepWritten(hist, full, text)` serialize together. If
  the text exceeds `MAX_SNAPSHOT_BYTES` (`2 MiB`) or matches the newest
  snapshot's SHA-256, `hist.record()` returns `false` without creating a
  duplicate. If writing the snapshot throws, the file save still succeeds and
  `keepWritten()` logs to stderr and emits one error `notice` per distinct error
  cause (`historyNotKept(hist.base, basename(full), reason)`), resetting the
  suppression latch once a later `record()` returns `true`.
- For `REQ-02`, tracked `gitDiscard()` (`source: "discard"`), disk `replace()`
  (`source: "replace"`), open-clean `Search.tsx` replace (`historyKeep`,
  `source: "replace"`), and document import overwrite (`importDocFile` /
  `importDocxBytes`, `B8`, `C3-D12`) call `hist.keep()`, bypassing
  `MAX_SNAPSHOT_BYTES` and failing closed with `copyNotKept(name, reason)` if
  unwritable (ADR 0009, 0021, 0022). Document import overwrite preserves
  `>2 MiB` docs as the newest `"Before Import"` snapshot, re-verifies writable
  state and deepest owner DB after async awaits (`C3-D4`), emits peer
  `historyChanged` (`C3-D1`), and fires `historyChanged.fire(key)` via
  `syncImportedBuffer`. Closed-file utility writes in Docs, PlanView,
  MarkdownInspector, and `commands.ts` call
  `backend.historyKeep(path).catch(() => {})` before `backend.write`.
- For `REQ-03` and `REQ-04`, blobs are UTF-8 encoded, hashed with SHA-256, and
  compressed via `Bun.gzipSync(raw, { level: 6 })` only when `raw_bytes >= 128`
  and the compressed payload is strictly smaller (`encoding = 'gzip'`, else
  `'raw'`). Decompression (`decodeBlob`) enforces a hard `MAX_DECODE_BYTES`
  (`32 MiB`) ceiling via `node:zlib` `gunzipSync(..., { maxOutputLength })`
  (and `MAX_DELTA_CHARS` during delta reads) to defeat gzip bombs (`C3-D3`),
  and all snapshot ID/label inputs reject or normalize non-string arguments
  cleanly (`C3-D3`). `computeLineDelta(before, after)` runs on write only when
  both current text length and predecessor byte size are `<= MAX_DELTA_CHARS`
  (`512 * 1024`), trims common prefix/suffix lines, uses exact LCS DP when
  `midA * midB <= 250_000` and an O(N) multiset fallback above that, normalizes
  CRLF/CR to LF so pure EOL edits yield `{ added: 0, removed: 0 }`, and omits
  delta badges when both counts are zero.
- For `REQ-05` and `REQ-06` (`Q5a`), labels are trimmed and capped at
  `120` characters (blank normalizes to `undefined`/`null`). Calling
  `checkpoint()` on text identical to the newest snapshot
  promotes it in-place (`pinned = 1`, without duplication, preserving the
  existing label when no new label is supplied). Adding a non-empty label to an unpinned snapshot in
  `History.tsx` auto-pins it, and clearing the label preserves the pinned state
  until explicitly unpinned.
- For `REQ-07`, every write transaction enforces four pruning steps while
  exempting `pinned = 1` rows and protecting the newly inserted snapshot from
  TTL/budget eviction: (1) per-file unpinned cap of `100` normal snapshots
  (`<= 2 MiB`); (2) per-file unpinned cap of `5` oversized snapshots (`> 2 MiB`);
  (3) `90`-day TTL only when `now >= 1_000_000_000_000` (synthetic test clock
  safety) and `time >= 1_000_000_000_000`; (4) `128 MiB` compressed blob budget
  per workspace SQLite database, evicting the oldest unpinned snapshot
  (`time ASC, seq ASC`) up to 10,000 iterations. Orphan blobs are deleted inside
  the write transaction, followed by `PRAGMA incremental_vacuum(64)` outside it.
- For `REQ-08` (`B9`, `Q3`, `C3-D2`, `C3-D11`), `backend.api.trash()` leaves
  local history intact so snapshots remain inspectable if a file is
  recreated/restored at the same path. `History` canonicalizes workspace roots
  via `resolveRealPath` (so macOS `/var` -> `/private/var`
  aliases never split history, `C3-D11`), and `historyKey`/`rename`/`migrateTo`
  match folder prefixes segment-wise so Unicode length-changing case folds
  (e.g. `İ` U+0130) never crop filenames or collide across files (`C3-D2`).
  Same-root `rename()` migrates both exact file rows and nested folder
  descendants, counting actual `res.changes`.
  Cross-root `rename()` calls `History.migrateTo(target, fromFull, toFull)`
  (serialized in canonical sorted `dbPath` order to prevent deadlocks), copying
  blobs, snapshots, labels, pins, deltas, and sources for exact files and folder
  subtrees into the destination DB first before
  deleting and vacuuming the source DB; if zero prior snapshots existed in the
  source DB, it falls back to seeding one `"save"` snapshot in the destination.
- `REQ-09` is withdrawn: snapshots kept as `.txt` files before SQLite are not
  listed, read, moved or cleared (ADR 0060). The files stay on disk.
- For `REQ-10` and `REQ-11` (`Q2`), `mergeHistoryTimeline` orders items by
  `time DESC, seq DESC` (snapshot `seq >= 0`, Git commits `-(i + 1)` preserving
  git-log order below same-millisecond snapshots). Git log queries up to `50`
  commits per file; `groupTimelineByDay` groups by local calendar day (`Today`,
  `Yesterday`, `<Month Day>`, `<Month Day, Year>`), while `formatRelativeTime`
  formats elapsed durations. The ADR 0050 funnel menu includes all 6
  `SnapshotSource` entries (`File Saved`, `Before Discard`, `Before Replace`,
  `Before Import`, `Before Restore`, `Manual Checkpoints`).
- For `REQ-12`, `REQ-13`, and `REQ-14` (`B1`, `B3`, `B4`, `Q2`, `Q4`),
  activating a snapshot or commit when no Compare Base is set opens `ReviewView`
  (`acceptSide: "original"`, `replaceable: true`, both panes read-only). When
  accepting Restore, `History.tsx` applies the text as one undoable edit via
  `applyText(path, restored)` and — when the pre-restore buffer differs from
  the restored text on a writable file — records a best-effort `"restore"`
  (`Before Restore`) safety snapshot via `backend.historyKeep(path, before,
  "restore")` (deduplicated if identical to the newest snapshot) and fires
  `historyChanged.fire(path)` only if `workspaceResetEpoch()` has not advanced
  (`C3-D6`). While `baseRev()` is active, clicking or pressing `Enter`/`Space`
  on another row compares it directly against `baseRev()` using chronological
  `(time, seq)` ordering (`B4`), activating the base row clears `baseRev()`,
  Compare-mode rows swap `.history-meta` for an inline `"Compare"` button so
  deltas never clip (`C3-D10`), and refreshed timelines reconcile `baseRev()`
  to clear deleted peer bases or update relabeled titles (`C3-D7`). History
  tracks its exact opened `Review` identity, awaits
  `openReview`/`openComparison` before updating `scrubKey`/`scrubMode`/`baseRev`,
  never force-closes another panel's review, closes its own replaceable review
  on file switch (`B1`), `CenterTabStrip` tab switch/close (`C3-D8`), or full
  workspace reset (`C2-D4`), and allows window `Escape` from Timeline rows to
  dismiss both comparison diffs and replaceable read-only Restore reviews
  without dropping focus or interfering with Agent/Tidy reviews (`C2-D5`).
  Loaded revision texts cache up to `61` entries (`revCache`, FIFO eviction);
  slider input debounces `45ms` while Prev/Next buttons scrub immediately.
- For `REQ-15`, `REQ-16`, `REQ-17`, and `REQ-18` (`B2`, `C2-D3`, `C2-D4`,
  `C2-D7`, `C2-D9`, `C3-D1`, `C3-D4`, `C3-D5`, `C3-D6`, `C3-D7`), every
  destructive action confirms via `choose()` with the safe Cancel default (ADR
  0009) and re-validates `workspaceResetEpoch()`, workspace identity,
  `folderSig`, read-only state, and mount lifetime after prompts/RPCs so
  mid-prompt workspace resets, folder unlocks, or unmounts never mutate another
  workspace or unconfirmed folder (`C3-D6`). Backend mutators re-verify open &
  writable state and resolve the deepest owning `History` DB after async awaits
  and inside `ws.alone` (`C3-D4`). In multi-root workspaces, `historyStats`
  aggregates across a snapshot of `[...ws.folders]`, and `historyClear()`
  without a path clears writable folders while skipping read-only roots AND
  excluding snapshots belonging to nested read-only subfolders inside writable
  parents (`C3-D5`, ADR 0056). Every history-mutating backend RPC (`write`,
  `replace`, `historyKeep`, `historyCheckpoint`, `historyLabel`,
  `historyDelete`, `historyClear`, `rename`, `gitDiscard`, `importDoc*`)
  broadcasts `historyChanged` (including `""` for workspace clears and folder
  renames) to sibling browser tabs via `Host.emitPeer`, and `state.ts` forwards
  both file paths and `""` to `historyChanged` listeners (`C3-D1`), while
  `Explorer.tsx` fires canonical paths (`C3-D7`). Both `History.tsx`
  (`canClearWorkspaceHistory`) and Settings' `StorageLimitsSection.tsx`
  (`!areAllWorkspaceFoldersReadOnly()`) enable workspace-wide `Clear Unpinned…`
  whenever any open folder is writable, skipping read-only folders and pinned
  checkpoints (cross-linked to `settings-themes-and-customizations.md`
  `REQ-13`). `History.tsx` handles workspace-wide `historyChanged.fire("")` by
  clearing `revCache`, `baseRev`, and active scrub state and reloading, resets
  `filter` to `"all"` on `onWorkspaceFullReset`, and tags its queries with
  `workspaceScopeKey` (including `workspaceResetEpoch()`, `wsResetNonce`, and
  folder read-only flags) so same-Primary resets and folder changes immediately
  invalidate stale rows and stats (`B2`, `C2-D4`, `C3-D6`). Closed-file utility
  writers (`Agent`, `Docs`, `Health`, `MarkdownInspector`, `PlanView`,
  `plan/run`, `commands`, `projectDocs`) broadcast `historyChanged.fire(...)`
  after `backend.write` so Timeline and Settings storage counters stay live
  (`C2-D9`).

---

## 3. Contracts, Settings & Knobs

Local History has **no user-editable `Settings` JSON keys** (`Q5b`); retention
limits are fixed ADR 0052 constants exposed via programmatic `HistoryOptions`,
and interactive controls live in the History panel UI.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | Timeline `filter` | `"all"` (def) | `"all"`, `"local"`, `"git"`, `"pinned"`, or any of 6 `SnapshotSource`s (incl. `"restore"`). |
| `KNOB-02` | Scrubber `scrubMode` | `"step"` (def) | `"step"` (prev->rev) or `"current"` (rev vs Current w/ Restore); switches live if scrubbing. |
| `KNOB-03` | Clear `keepPinned` | `true` (def) | `true` preserves pinned checkpoints; `false` clears all for file (`historyClear`). |
| `KNOB-04` | `keep` / `keepLarge` | `100` / `5` (def) | `HistoryOptions` per-file unpinned caps (`>=1`); fixed constants in app (`Q5b`). |
| `KNOB-05` | `maxAgeMs` | `90d` (def) | `HistoryOptions` unpinned TTL (`7776000000ms`); `<=0` disables; real epoch `>=1e12` only. |
| `KNOB-06` | `workspaceBudget` | `128 MiB` (def) | `HistoryOptions.workspaceBudgetBytes`; `<=0` disables; evicts oldest unpinned blobs first. |
| `KNOB-07` | `baseRev` & `pinned` | `null` / `false` | Session compare base rev (`Q4`); per-snapshot `pinned` bool & `label` (`<=120` chars, `Q5a`). |
| `CTR-01` | SQLite schema/WAL | Schema `v1` | `<dirs.data>/history/<rootKey>.sqlite`; lazy open; 5 PRAGMAs; `meta`/`blobs`/`snapshots`. |
| `CTR-02` | Path key & ID | SHA-1 / `t-seq` | `historyKey` 16-hex SHA-1 w/ OS case fold; ID `^\d+-\d+$` strictly validated (no traversal). |
| `CTR-03` | Serial & close | Per-DB `Serial` | Serializes per `dbPath` (sorted pair for `migrateTo`); `closed` guard blocks post-close reopen. |
| `CTR-04` | Backend RPC API | `BackendApi` (8) | `history`, `snapshot`, `historyKeep(p,t?,s?)`, `historyStats`, `Checkpoint/Label/Delete/Clear`. |
| `CTR-05` | Workspace & RO | Fail-closed RO | Read RPCs require `ws.inside()`; mutating RPCs require `ws.assertWritable()`; clear skips RO. |
| `CTR-06` | Safety copy cap | `2 MiB` / none | `MAX_SNAPSHOT_BYTES=2 MiB` on `record()`; `keep()` uncapped & throws; `copyNotKept` wording. |
| `CTR-07` | Row-file guard | Source-invariant | `fileOf()` first line in 5 handlers; no `const path = activePath()`; export `stillFor`/`rowsFor`. |
| `CTR-08` | Restore guard | Source-invariant | Guard untitled/ws, `doc.binary`, `docVersion` drift, `!applyText()`, disposed/path check. |
| `CTR-09` | Search & UI hook | Source-invariant | `historyKeep` before `replaceInModel`; `.history-row` CSS & Codicons; `replaceable: true`. |
| `CTR-10` | Keyboard & ARIA | ADR 0010 / 0050 | `role="listbox"` + day `group`s, roving tabindex, `Shift+F10` menu, slider `aria-valuetext`. |
| `CTR-11` | 27-theme AA & data | `>=4.5:1` / pub | Scrubber, banner, toggle, deltas & active row pass WCAG AA across 27 themes; zero secrets. |

**Contract & source-invariant details:**
- For `CTR-01`, per `.agents/skills/ssl-studio-storage/SKILL.md` and ADR 0052,
  `ensureDb()` executes `PRAGMA auto_vacuum = INCREMENTAL;`,
  `PRAGMA journal_mode = WAL;`, `PRAGMA synchronous = NORMAL;`,
  `PRAGMA busy_timeout = 5000;`, and `PRAGMA foreign_keys = ON;` in order before
  creating `meta`, `blobs`, `snapshots`, and indexes
  `idx_snapshots_file_order`, `idx_snapshots_time`, `idx_snapshots_sha256`.
  Read-only queries (`list`, `stats`) never create `<rootKey>.sqlite` or the
  history base directory before the first write.
- For `CTR-07` (`test/pass3LowsBackendProcesses.test.ts:1220-1229`),
  `src/view/panels/History.tsx` MUST preserve:
  - Handlers `showSnapshot`, `showCommitVsCurrent`, `showCommitDiff`,
    `openSnapshotMenu`, and `openCommitMenu` declared as
    `const <name> = async (snap|commit: Loaded<...>) => {` with
    `const path = fileOf(snap|commit);` on their exact first line.
  - `compareTwoRevs` starting with `const path = fileOf(a); if (!path) return;
    if (b.forPath !== path) return notify(`.
  - Zero occurrences of `const path = activePath();` anywhere in `History.tsx`.
  - Exported `stillFor` and `rowsFor` pure helpers.
- For `CTR-08` (`test/r6cGitReviewHistoryDiff.test.ts:378-386`), `History.tsx`
  MUST preserve the substrings `!path.startsWith("untitled:") && Boolean(root &&
  isInside(root, path))`, `if (doc.binary) return notify`,
  `const docVersion = doc.model.getVersionId()`,
  `if (doc.model.getVersionId() !== docVersion)`,
  `if (!applyText(path, restored))`, and
  `activePath() !== path || doc.model.isDisposed()`.
- For `CTR-09`, `test/pass4MainLowsSearchGit.test.ts:505-512` guards
  `backend.historyKeep(at)` before `replaceInModel(...)` in `Search.tsx`,
  `test/historySqlite.test.ts:491-505` guards Codicon registrations
  (`bookmark`, `diff`, `history`, `save`, `pin`, `pinned`, `filter`,
  `filter-filled`, `git-commit`, `trash`), `.history-title-actions`,
  `.history-scrubber`, `.history-row-acts` (no `.git-row` / `.git-acts`), and
  `replaceable: true` in `History.tsx`, `test/solid2AuditEditors.test.ts:560`
  guards `export const closeComparison = () => void (currentReview?.compare &&
  flow.close());` in `Review.tsx`, and `test/settingsViewAssurance.test.ts:541`
  guards `statsSeq`, `expectedRoot`, and `disposed` in
  `StorageLimitsSection.tsx`.
- For `CTR-11`, `.history-panel` declares `container: history / inline-size`
  and hides `.history-sub` and `.history-sha` at `max-width: 260px` so narrow
  sidebars never clip labels or timestamps (`src/view/style.css:570, 621-623`).

**Cross-cutting links:**
- Multi-root folder ownership, fail-closed RO locks & cross-root rename:
  [Multi-Root Workspaces](multi-root-workspaces.md) (`REQ-10`, `REQ-14`, `STATE-10`, `CTR-03`)
- `ReviewView`, `reviewFlow`, Git log/show/discard & diff formats:
  [Source Control & Review](source-control-and-review.md) (`REQ-13`, `REQ-16`, `CTR-08`)
- Search Replace `historyKeep` & `historyChanged` contracts:
  [Search & Replace](search-and-replace.md) (`REQ-16`, `REQ-17`, `CTR-04`)
- Editor `save()`, `applyText()`, undo stack & hot-exit unsaved buffers:
  [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)
- Explorer rename/trash & atomic write serialization (`ws.alone`):
  [Explorer & Workspace Files](explorer-and-workspace-files.md) (`REQ-05`, `CTR-02`)
- Settings `History & Limits` section & house-style `limits.historyEntries`:
  [Settings, Themes & Customizations](settings-themes-and-customizations.md) (`REQ-13`, `KNOB-11`)
- Panel docking, Activity Bar `history` view, `Rows`/`Menu`/`choose`/`ask`:
  [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)
- SQLite PRAGMAs, XDG paths & public data boundaries:
  [Storage Skill](../../.agents/skills/ssl-studio-storage/SKILL.md), `AGENTS.md`

---

## 4. States & Failure Modes

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | No open file | Empty hint | Hides scrubber; disables Checkpoint & Clear File; loads when a file opens. |
| `STATE-02` | Untitled / outside | Empty, no RPC | Skips history/git IPC; disables file actions; activates after Save As into workspace. |
| `STATE-03` | Loading / switch | Instant clear | Drops old rows & late replies via `rowsFor`/`stillFor`; resets base/scrub/cache & own review. |
| `STATE-04` | Filter empty/scrub | Empty + chip | Shows filter-empty hint & chip; never renders `N+1 / N`; resets hidden scrub cleanly. |
| `STATE-05` | Concurrent same-ms | Monotonic `T-N` | Serializes `Promise.all` writes (`T-0..T-N`), sorts numerically; deletes never reuse `seq`. |
| `STATE-06` | Large file `>2 MiB` | Skip / 5 large | `record()` returns `false`; `keep()` stores full & caps 5 large unpinned; delta skips `>512 KiB`. |
| `STATE-07` | External DB unlink | Reopen on access | Detects `dev`/`ino` mismatch on `<rootKey>.sqlite`, closes stale fd & reopens cleanly. |
| `STATE-08` | Active review open | Prompt replace | Actionable Agent/Tidy review prompts `Replace it?`; `Keep` leaves both untouched (`B1`). |
| `STATE-09` | Workspace clear | Sync both views | Clears writable roots, keeps pinned, resets cache/base/scrub & refreshes History + Settings. |
| `STATE-10` | Close / dispose | Close SQLite | Closes all folder handles on switch/remove/dispose; `closed` guard blocks late reopen (`B7`). |
| `ERR-01` | Invalid snap ID | Reject `bad id` | Validates `^\d+-\d+$` before DB/FS access; rejects traversal (`../x`) with `bad snapshot id`. |
| `ERR-02` | Outside-ws path | Reject outside | `ws.inside()` / `ws.assertWritable()` throw `outside the workspace` before DB access. |
| `ERR-03` | Read-only folder | Block writes | Rejects mutating RPCs; says so in one line & disables restore/checkpoint/delete; unlock recovers. |
| `ERR-04` | Unwritable base | Notice / refuse | Save succeeds w/ 1-time `historyNotKept` notice; discard/replace refuse w/ `copyNotKept`. |
| `ERR-05` | Doc drift/disposed | Block restore | Keeps review open w/ drift/disposed error if buffer changed or closed; reopen diff retries. |
| `ERR-06` | Binary file action | Notify non-text | Notifies `"is not text"`; skips diff/checkpoint; leaves scrubber idle w/o stuck highlight. |
| `ERR-07` | Stale row action | Refuse via `fileOf` | Notifies row belongs to non-active file; never opens or restores wrong file's text. |
| `ERR-08` | Read / IPC failure | Alert / toast | Shows `role="alert"` banner or error toast; panel stays usable & Refresh retries cleanly. |
| `ERR-09` | Corrupt SQLite DB | Quarantine & warn | Moves corrupt `.sqlite` to `.corrupt-<ts>`, unlinks WAL/SHM, recreates DB & emits 1-time notice. |

---

## 5. Design Deltas

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-03` | Initial draft | — | Phase 1 brownfield spec from ADRs 0009/0052/0056 & code. |
| `2026-12-03` | Confirm Q1–Q5 & B1–9 | Draft & Q1–Q5 | Locked DB quarantine, Before Restore, cross-root migrate, base click, pins & B1–B9 fixes. |
| `2026-12-03` | Ratchet QA D1–D4 | Pass 1 findings | Null-safe RPC args, collision blob GC/vacuum, atomic stats rollback, and slider DOM snap-back. |
| `2026-12-03` | Ratchet QA D5–D7 | Pass 2 findings | Guarded migrateTo/snapshot against mid-await close data loss and fixed 45-59s 0m ago label. |
| `2026-12-03` | Ratchet QA D8 | Pass 3 finding | Guarded ensureDb and legacy ops against synchronous onQuarantine -> close() re-entrancy. |
| `2026-12-06` | Cycle 2 C2-D1..D9 | Pass 1 findings | Guarded historyFor/prompts/full-reset, fixed Solid 2 reads, Restore Esc, 10% AA scrub & stats sync. |
| `2026-12-06` | Cycle 2 P2-D1..D4 | Pass 2 findings | Removed historyFor primary fallback, guarded import/unmount races & tuned base banner to 10% AA. |
| `2026-12-13` | Cycle 3 C3-D1..12 | Pass 1 findings | Peer sync all RPCs, Unicode/symlink keys, gzip cap, RO TOCTOU/nested clear, epoch/base/tab fixes. |
| `2026-12-13` | Cycle 3 P2-D1..D5 | Pass 2 findings | WAL-safe VACUUM INTO adopt, schema/alias legacy, replaceable nav, fail-closed RO, revCache gen. |
| `2026-12-13` | Cycle 3 P3-D1..D4 | Pass 3 findings | Rename merges alias legacy, post-adopt close guard, closeTab/stepTab dismiss & base compare guard. |
| `2026-12-13` | Cycle 3 QA PASS | — | Fresh Pass 4 qa-evaluator PASS (55/55) on Bun 1.4.4, 18-file CI sweep & live Chromium. |
| `2026-12-16` | ADR 0060 | Old snapshot files | `.txt` snapshots and databases under a symlink's path are no longer read. |
| `2026-12-26` | Click on a commit | Against the file now | It shows what the commit changed. A mode that was pressed goes for every row. |
| `2026-12-28` | Older and Newer | Lost the keyboard | The keyboard stays on the button, and at either end goes to the other one (`REQ-14`). |
| `2026-12-28` | Back at Current | Script took the keys | With `vs Current` the last step leaves the keyboard in History, on Older (`REQ-14`). |
| `2026-12-28` | Another file's entry | The bare name | The notice gives the path in the project when the open file has the same name (`REQ-12`). |
| `2026-12-28` | Older, pressed twice | Went back by one | At the oldest revision one press too many does nothing (`REQ-14`). |
| `2026-12-28` | Delete a snapshot | Opened on Delete | The question opens on “Cancel”, and Enter pressed twice deletes nothing (`REQ-15`). |

---

## 6. Verification & Traceability

Default-FAIL traceability matrix. Status becomes `PASS` only after observed
deterministic test execution and independent `qa-evaluator` verification.

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, contract` | `test/localHistoryAssurance.test.ts`, `test/bun.test.ts`, `test/r1aBackendSecurity.test.ts` |
| `REQ-02` | `PASS` | `unit, contract` | `test/localHistoryAssurance.test.ts`, `test/pass4MainLowsSearchGit.test.ts` (B8/Q2/D1) |
| `REQ-03` | `PASS` | `unit` | `test/localHistoryAssurance.test.ts`, `test/historySqlite.test.ts` |
| `REQ-04` | `PASS` | `unit` | `test/localHistoryAssurance.test.ts`, `test/historySqlite.test.ts` |
| `REQ-05` | `PASS` | `unit, live-ui` | `test/localHistoryAssurance.test.ts`, `test/historySqlite.test.ts`; QA Chrome verified |
| `REQ-06` | `PASS` | `unit, live-ui` | `test/localHistoryAssurance.test.ts`, `test/historySqlite.test.ts`; QA Chrome verified |
| `REQ-07` | `PASS` | `unit, state-machine` | `test/localHistoryAssurance.test.ts` (8-row pairwise + 85-step FSM + D2 GC) |
| `REQ-08` | `PASS` | `unit, contract` | `test/localHistoryAssurance.test.ts`, `test/multiRootAssurance.test.ts` (Q3/B9/D2/D5/D8) |
| `REQ-10` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts` (B4/D7), `test/historySqlite.test.ts`; QA Chrome |
| `REQ-11` | `PASS` | `pairwise, live-ui` | `test/localHistoryViewAssurance.test.ts` (20-row pairwise, Q2); QA Chrome verified |
| `REQ-12` | `PASS` | `unit, live-ui` | `test/localHistoryAssurance.test.ts`, `test/localHistoryViewAssurance.test.ts`; QA Chrome |
| `REQ-13` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts` (Q4 + 20-row pairwise + 75-step FSM); QA Chrome |
| `REQ-14` | `PASS` | `pairwise, live-ui` | `test/localHistoryViewAssurance.test.ts` (B3/D4 + 20-row pairwise + FSM); QA Chrome |
| `REQ-15` | `PASS` | `unit, live-ui` | `test/localHistoryAssurance.test.ts`, `test/localHistoryViewAssurance.test.ts`; QA verified |
| `REQ-16` | `PASS` | `unit, live-ui` | `test/localHistoryAssurance.test.ts` (D3), `test/localHistoryViewAssurance.test.ts`; QA |
| `REQ-17` | `PASS` | `unit, live-ui` | `test/localHistoryAssurance.test.ts` (Q3), `test/localHistoryViewAssurance.test.ts` (B2) |
| `REQ-18` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts` (B2 + 75-step FSM); QA Chrome verified |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/localHistoryViewAssurance.test.ts` (20-row pairwise); QA Chrome verified |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/localHistoryViewAssurance.test.ts` (20-row pairwise); QA Chrome verified |
| `KNOB-03` | `PASS` | `pairwise` | `test/localHistoryAssurance.test.ts` (8-row pairwise), `test/localHistoryViewAssurance.test.ts` |
| `KNOB-04` | `PASS` | `pairwise` | `test/localHistoryAssurance.test.ts` (8-row pairwise) |
| `KNOB-05` | `PASS` | `pairwise` | `test/localHistoryAssurance.test.ts` (8-row pairwise) |
| `KNOB-06` | `PASS` | `pairwise` | `test/localHistoryAssurance.test.ts` (8-row pairwise) |
| `KNOB-07` | `PASS` | `pairwise, live-ui` | `test/localHistoryAssurance.test.ts`, `test/localHistoryViewAssurance.test.ts`; QA Chrome |
| `CTR-01` | `PASS` | `contract` | `test/localHistoryAssurance.test.ts` (PRAGMAs, schema v1, lazy init, D2, 85-step FSM) |
| `CTR-02` | `PASS` | `contract, unit` | `test/localHistoryAssurance.test.ts`, `test/r1bSettingsHistoryHost.test.ts` |
| `CTR-03` | `PASS` | `state-machine` | `test/localHistoryAssurance.test.ts` (B7/D5/D6/D8 + 85-step FSM + Pass 4 probes) |
| `CTR-04` | `PASS` | `contract` | `test/localHistoryAssurance.test.ts` (Q2/D1), `test/historySqlite.test.ts` |
| `CTR-05` | `PASS` | `contract, unit` | `test/localHistoryAssurance.test.ts`, `test/multiRootAssurance.test.ts` |
| `CTR-06` | `PASS` | `contract, unit` | `test/localHistoryAssurance.test.ts`, `test/pass4MainLowsSearchGit.test.ts` |
| `CTR-07` | `PASS` | `contract` | `test/localHistoryViewAssurance.test.ts`, `test/pass3LowsBackendProcesses.test.ts` |
| `CTR-08` | `PASS` | `contract` | `test/localHistoryViewAssurance.test.ts`, `test/r6cGitReviewHistoryDiff.test.ts` |
| `CTR-09` | `PASS` | `contract` | `test/localHistoryViewAssurance.test.ts`, `test/historySqlite.test.ts` |
| `CTR-10` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts` (ARIA & keyboard); QA Chrome verified |
| `CTR-11` | `PASS` | `unit, live-ui` | `test/localHistoryAssurance.test.ts`, `test/localHistoryViewAssurance.test.ts`; QA 4-pt |
| `STATE-01` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts` (75-step FSM); QA Chrome verified |
| `STATE-02` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts` (75-step FSM); QA Chrome verified |
| `STATE-03` | `PASS` | `state-machine, ui` | `test/localHistoryViewAssurance.test.ts` (B1 + 75-step FSM), `test/pass3LowsBackendProcesses.test.ts` |
| `STATE-04` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts` (B3 + 75-step FSM); QA Chrome verified |
| `STATE-05` | `PASS` | `state-machine` | `test/localHistoryAssurance.test.ts` (85-step FSM), `test/r1bSettingsHistoryHost.test.ts` |
| `STATE-06` | `PASS` | `unit` | `test/localHistoryAssurance.test.ts` (8-row pairwise), `test/pass4MainLowsSearchGit.test.ts` |
| `STATE-07` | `PASS` | `state-machine` | `test/localHistoryAssurance.test.ts` (external unlink + 85-step FSM) |
| `STATE-08` | `PASS` | `state-machine, ui` | `test/localHistoryViewAssurance.test.ts` (B1/D4 + 75-step FSM); QA Chrome verified |
| `STATE-09` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts` (B2 + 75-step FSM); QA Chrome verified |
| `STATE-10` | `PASS` | `state-machine` | `test/localHistoryAssurance.test.ts` (B7/D5/D6/D8 + 85-step FSM + Pass 4 probes) |
| `ERR-01` | `PASS` | `unit` | `test/localHistoryAssurance.test.ts`, `test/bun.test.ts` |
| `ERR-02` | `PASS` | `unit` | `test/localHistoryAssurance.test.ts` |
| `ERR-03` | `PASS` | `unit, live-ui` | `test/localHistoryAssurance.test.ts`, `test/localHistoryViewAssurance.test.ts`; QA verified |
| `ERR-04` | `PASS` | `unit` | `test/localHistoryAssurance.test.ts`, `test/pass4MainLowsSearchGit.test.ts` |
| `ERR-05` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts`, `test/r6cGitReviewHistoryDiff.test.ts` |
| `ERR-06` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts` (B3/D4 + 75-step FSM); QA Chrome verified |
| `ERR-07` | `PASS` | `unit` | `test/localHistoryViewAssurance.test.ts`, `test/pass3LowsBackendProcesses.test.ts` |
| `ERR-08` | `PASS` | `unit, live-ui` | `test/localHistoryViewAssurance.test.ts`; QA Chrome verified (0 runtime errors) |
| `ERR-09` | `PASS` | `unit, state-machine` | `test/localHistoryAssurance.test.ts` (Q1/D3/D8 quarantine + corrupt gzip + FSM + probes) |

---

## 7. Open Questions & Ambiguities

- None. All product-intent questions (`Q1`–`Q5`) were confirmed by the user on
  `2026-12-03` and incorporated into Sections 1–4.
