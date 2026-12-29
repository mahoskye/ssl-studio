# Feature: Source Control & Review

- **Status:** `Active`
- **Area:** `src/bun/{git,backend}.ts`, `src/shared/{gitStatus,gitRemote,lineDiff,conflicts}.ts`, `src/view/{git,StatusBar,commands,state,style.css}.*`, `src/view/panels/{Git,gitTree}.*`, `src/view/editor/{Review,reviewFlow,gitMarks,conflictMarks}.*`
- **Last Verified:** `2026-12-25`
- **Related Docs:** [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0020](../adr/0020-the-shell-does-what-vs-code-does-and-stays-its-own.md), [ADR 0022](../adr/0022-source-control-is-the-users-own-git.md), [ADR 0085](../adr/0085-branches-are-made-and-merged-here-and-a-conflict-is-settled-in-the-file.md), [ADR 0091](../adr/0091-a-release-has-its-tag-and-one-commit-is-brought-over.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0031](../adr/0031-manual-catalog-reconciliation.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0049](../adr/0049-the-status-bar-starts-with-the-services.md), [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [Multi-Root Workspaces](multi-root-workspaces.md), [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md), [Explorer & Workspace Files](explorer-and-workspace-files.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers track scripts, SQL data sources, registries, and working documents in local Git repositories and review diffs before staging, committing, restoring local history, resolving disk save conflicts, or accepting AI agent edits. Source Control & Review integrates the user's own local `git` executable (ADR 0022) for repository discovery, status, staging, committing, safe history-backed discarding, fetching, pulling and pushing when asked, changing the last commit while no remote has it, local branch switching, local stashing, single-line blame, and commit history inspection; draws live line-change marks in Monaco editor margins; and provides a unified, multi-format `ReviewView` (Side-by-Side, Inline, Rendered Markdown, and CSV/TSV Table) for read-only comparisons and guarded actionable reviews.

**Non-goals (explicitly out of scope):**
- Going to a remote unasked (no fetch on a timer), accounts or passwords in the app, forced pushes, `clone`, and managing remotes (ADR 0022).
- Rewriting committed history beyond the last commit, or a commit a remote has (`rebase`, `reset --hard`, force checkout, `clean -f`) (ADR 0022).
- A merge editor with three panes, or hunk/line-level partial staging or reverting; files, those in conflict too, are edited in their own tabs (`docs/VSCODE-AUDIT.md`, ADR 0022, ADR 0085).
- Deleting or renaming branches, merging a remote's branch other than by a pull, several commits brought over at once, and annotated tags (ADR 0091).
- Git gutter marks in CodeMirror 6 Markdown Live Preview (gutter marks attach to Monaco code editors only).
- Owning multi-root folder membership, `.ssl-workspace` persistence, fail-closed read-only lock policy, or `git.reposOpen` (cross-linked to [Multi-Root Workspaces](multi-root-workspaces.md)).
- Owning SQLite local history storage (`src/bun/history.ts`), Markdown diff segmentation (`src/shared/markdownDiff.ts`), or shell StatusBar/menu/tab strip primitives (cross-linked to sibling specs and ADRs).

---

## 2. Current Behavior

Observable, testable requirements backed by ADRs `0009`, `0010`, `0022`, `0032`, `0034`, `0056`, `docs/VSCODE-AUDIT.md`, existing tests, and confirmed product decisions (`Q1`–`Q8`).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Local Git status | Open / git / focus | Runs local `git` w/ English msgs, parses porcelain v2, detects `.git` appearing or gone. |
| `REQ-02` | Subdir repo scope | Folder inside repo | Lists workspace folder only, counts `stagedOutside`, resolves cross-subdir staged renames. |
| `REQ-03` | Nested repo guard | Repo / submodule | Tags untracked nested repos & tracked submodules (`S...`) `repository: true`; skips discard. |
| `REQ-04` | Stage & unstage | Row/folder/section | Batches by `100`, warns on unsaved edits, unstages rename pairs & unborn HEAD (`rm --cached`). |
| `REQ-05` | Local commit | Button / Ctrl+Enter | Checks repo/conflicts/staged/msg/unsaved, runs hooks (`120s`), shows git words, counts `50`/`72`. |
| `REQ-06` | Safe discard | Row/folder/bulk | Confirms w/ danger btn (naming unsaved edits), keeps history, hides web trash, reloads tabs. |
| `REQ-07` | Init local repo | Empty repo CTA/menu | Runs `git init` when outside any repo and writable; refuses nested init; refreshes status. |
| `REQ-08` | Local branch switch | Pill / cmd / menu | Lists local branches and those only on a remote; confirms dirty edits, switches, syncs tabs. |
| `REQ-09` | Local stash ops | Btn / cmd / menu | Stashes all, new files too, or chosen ones; pops/applies a specific `stash@{n}` w/ dirty confirm. |
| `REQ-10` | Line blame & ticket | Cmd / menu / btn | Blames line (warns if dirty, notes past-EOF), offers commit diff, ticket open/search, SHA copy. |
| `REQ-11` | Changes list & tree | Panel render / menu | Shows Merge/Staged/Changes (`<=500`), List/Tree, Collapse All, hover & keyboard folder menus. |
| `REQ-12` | Commit Graph & diff | Graph accordion | 25 commits & older ones, in lanes, with refs & files; what the branch has (0095); a commit's menu. |
| `REQ-13` | Ticket & doc aids | Stage / active tkt | Ticket chips, draft msg, branch mismatch, doc readiness (incl. multi-root Primary) & changelog. |
| `REQ-14` | Git diff comparison | Click row / menu | Opens read-only `ReviewView` (switches `centerView`), keeps sidebar focus w/ shell Esc close. |
| `REQ-15` | Multi-format Review | Open diff / review | Monaco Split/Inline, WCAG AA Rendered Markdown w/ scroll sync, & LCS-backed CSV/TSV Table diff. |
| `REQ-16` | Actionable Review | Accept / Reject/Esc | Keeps preview tab, locks target close, enforces RO/blocked, confirms edit loss, keeps CRLF. |
| `REQ-17` | Editor gutter marks | Open / edit / stage | Diffs live Monaco buffer vs index (`300ms`), guards model/repo match, draws shape-distinct bars. |
| `REQ-18` | Shell & tree sync | Status / save/focus | Status bar branch + total count (repo breakdown tooltip), Activity badge, Explorer marks. |
| `REQ-19` | Multi-repo Git UI | 2+ folders open | Stacks repos w/ unified drafts, overflow commit/draft, shared-repo paths, Primary drift/branch. |
| `REQ-20` | Read-only Git APIs | History/Docs/Agent | Exposes `gitLog`, `gitShow`, `gitDiff`, `gitTags`, `gitHeadSha` & `gitRangeLog`. |
| `REQ-21` | Fetch & pull | Button / cmd / menu | Fetches with the machine's sign-in; where both sides went on, a pull asks before it merges. |
| `REQ-22` | Push & publish | Button / cmd / menu | Sends this branch only, never forced; behind it offers a pull, unpublished it asks first. |
| `REQ-23` | Amend last commit | Cmd / menu | Adds what is staged and takes the new message; refused once a remote has the commit. |
| `REQ-24` | Undo last commit | Cmd / menu | Leaves its changes staged and its message in the box; refused once a remote has the commit. |
| `REQ-25` | Make & merge branch | Pill / cmd / menu | Makes a branch; merges a local one, asked how (0096); shows each side; a merge can be given up. |
| `REQ-26` | Settle a conflict | Row / merge / lens | Opens the file as text at its first conflict; takes current, incoming or both; then stages. |
| `REQ-27` | Stage a part | Diff / cmd / menu | Stages or unstages one change or the selected lines, index only; refused if a text changed. |
| `REQ-28` | Diff follows git | Commit / stage | An open comparison shows what differs now, or says that nothing differs any more. |
| `REQ-29` | Files changed since | Cmd / menu | Lists files since a tag, branch or commit with change and named tickets, saved as a CSV. |
| `REQ-30` | Tags | Cmd / menu / graph | Names a commit; deletes or pushes one tag when asked; a branch can begin at a tag or commit. |
| `REQ-31` | Bring one over | Cmd / menu | Offers commits not here first; keeps message & author; a conflict goes as in a merge. |
| `REQ-32` | Revert a commit | Graph / cmd / menu | Takes one commit back into the staged changes with its message; committed or given up by hand. |
| `REQ-33` | Go to a change | `Alt+F5` / arrows | Steps to the next or previous change, in a comparison in each layout and in an open file. |
| `REQ-34` | Tag or commit | Cmd / list / graph | Switches to a tag or commit, on no branch, and asks before commits there are left (0115). |

**Behavioral details:**
- For `REQ-01` and `REQ-02`, `Git.repository(true)` checks `nearestDotGit(root)` on each `status()` or `init()` call so a folder initialized in a terminal (`git init`), cloned later, or stripped of `.git` is discovered without restarting the app, while avoiding redundant `rev-parse` spawns when `.git` has not moved. Paths inside a subdirectory workspace preserve leading spaces in both `--show-prefix` and `-z` filenames, and `git.diff()` defaults to `-- .` so parent-repository changes outside the workspace folder are never leaked.
- For `REQ-03` (`Q6`, `C3-1`), `parseStatus()` tags tracked submodule entries (`1 XY S...`) with `repository: true`, and `Git.status()` tags untracked directory entries ending in `/` with `repository: true`. `Git.follows()` runs `scanOwnRepositories()` and fails closed whenever any nested `.git` is found OR the bounded scan is truncated (depth/entry cap or unreadable subfolder), refusing discard/trash on both UI and backend paths; `Stage All` / `stageFolderFiles()` skip nested repos with an explanatory notice.
- For `REQ-04` and `REQ-05` (`C3-2`, `C3-7`), `unstagePaths()` and `Git.unstage()` include both sides of staged renames (including cross-subdir renames whose source lived outside the workspace folder inside `realTop`). `gitStage` / `gitUnstage` reject workspace root pathspecs, and all mutating Git RPCs re-verify workspace liveness and read-only blockers (including shared-repo siblings and nested RO folders) both before and inside locks/FIFO pre-spawn guards. `Git.commit()` respects the user's Git identity, signing, and hooks, returning git's first output line on success and surfacing git's full refusal text without clearing the commit message draft on failure; commit shortcut labels (`Cmd+Enter` on macOS, `Ctrl+Enter` elsewhere) use `displayKeyForPlatform` from `src/view/keys.ts`.
- For `REQ-06` (`Q2`, `B8`), both single-file `discard()` and bulk `discardMany()` warn explicitly in the danger confirmation dialog when any target tracked file has open unsaved editor edits (`state.dirty[canon]`), wrap `backend.gitDiscard()` in `changingOnDisk()`, check `backend.sizes()` afterward to call `fileRemoved()` or `revert()`, fire `historyChanged`, and suppress duplicate `treeVersion` polling via `suppressedTreeVersion`. In the browser host (`!inApp`), `"Move to trash…"` is omitted from context menus and row buttons for untracked files, and bulk discard excludes untracked files upfront with a desktop-only notice before opening the confirmation modal.
- For `REQ-08` and `REQ-09` (`Q1`, `Q3`, `B12`), before switching local branches (`gitSwitchBranchForRepo`) or running mutating stash actions (`push`, `pop`, `apply` in `gitStashForRepo`), open dirty documents belonging to the target repository trigger a `choose()` confirmation listing them (`Save all & continue`, `Continue without saving`, or `Cancel`). `resolveGitCommandRepo` matches `folderRoots` for merged shared-repo RO locks up front before prompting, and every async branch/stash/blame/discard/reconcile continuation checks workspace identity and mid-dialog RO state before mutating disk. After git mutates disk, open clean documents in that repo are reconciled immediately (reloaded if changed, removed if deleted) while dirty documents surface external-change conflicts if altered on disk, without triggering a duplicate `treeVersion` poll. Selecting a stash entry in `List stashes (N)` opens a follow-up QuickPick offering `Apply <ref>` / `Pop <ref>` (on writable repos, validated against `/^stash@\{\d+\}$/`) or copying its summary (on read-only repos).
- For `REQ-21` and `REQ-22`, one button beside the branch says what is due (`remoteDue()`: Publish, Pull n, Push n) and is not there when nothing is. The network step runs beside the queue (`aside()`), so status and staging answer meanwhile; the merge of a pull runs inside it. `gitRemote` answers with where it stopped (`publish`, `choose`, `diverged`, `behind`, `conflict`) and `gitRemoteForRepo()` asks there. A branch that follows one of another name (made from `origin/main`) is published under its own.
- For `REQ-23` and `REQ-24`, the commit is named by its SHA: one made meanwhile in a terminal is not changed in its place. The message box says that it is changing the last commit, takes the keyboard, and Cancel puts it back; words typed before stay.
- For `REQ-25` and `REQ-26` (ADR 0085), `Git.merge()` answers `conflict` and `gitMergeBranchForRepo()` opens the first file there. `conflictsIn()` finds the sides, `conflictMarks.ts` draws them and offers them as code lenses in every language, and `takeSide()` is one undo step. `setConflictedPaths()` keeps a file in conflict in Source or Text while it is open, unless another view is chosen. `savedForCommit()` counts a file as settled by what the editor holds. A script with marks is not formatted on save.
- For `REQ-26` (ADR 0087), a merge says how many files are in conflict and opens first one that has marks. A binary file in conflict has a page (`SidesOfConflict` in `FileView.tsx`) that says whose side is in the folder and offers both. "No conflict is left in…" goes when the file is staged or another is in front.
- For `REQ-27` (ADR 0087), `stageParts.ts` makes the text to stage from the two that were shown and the changes chosen, and `Git.stageParts()` enters it with `hash-object` and `update-index`. It compares both texts with git and the folder first and refuses where one is another by now. The file in the folder is never written. From the editor the file has to be saved.
- For `REQ-28`, a comparison is given `follow`, asked at each status of git (`comparedNow()`). It follows the editor's wrap setting, and `Alt+Z` works in it.
- For `REQ-29` (ADR 0087), `Git.filesSince()` lists what differs from the place that is named and was changed here since the two parted (a bug mended on both sides alike is no difference), and reads each commit's own changes (`log -c`), and `filesSince.ts` puts the tickets to the files. Words like `UTF-8` are no ticket unless the project has tickets of that name. The notice says what is not in the list: changes that are not committed, and commits that only the other side has.
- For `REQ-30` (ADR 0091), `Git.createTag()` names a commit without signing, `pushTag()` sends that tag alone, and a tag that is there already is refused, here and on the remote. `Git.createBranch()` takes `from`, a full ref or an id.
- For `REQ-31` (ADR 0091), `Git.commitsToPick()` compares with `--cherry-pick --right-only` and puts the last ones that were `brought` over under them, and `Git.cherryPick()` refuses a merge and what is under way. `GitStatus.step` says that it is no merge that is under way; `merging` has its message. `abortMerge()` gives up any of the three and keeps what was staged beside it, and the commits before it where a terminal began with several (`toCome`, `between`, from git's `sequencer/todo`). One that changes nothing here is skipped.
- For `REQ-32` (ADR 0091), `Git.revert()` never commits: it runs `git revert --no-commit`, which leaves `REVERT_HEAD`, so the box, the branch label and `abortMerge()` treat it as a step under way. It refuses a merge, staged changes (they would go into the same commit) and a commit of which nothing is left. `stepMessage()` puts the ticket first where the reverted commit began with one of the project's keys.
- For `REQ-34` (ADR 0115), `Git.checkoutAt()` takes a full ref or a commit's id and runs `git switch --detach`. `Git.branches()` counts as `alone` the commits that no branch, tag or remote names, and `leavesCommitsAlone()` asks about them before each switch and before a branch that begins elsewhere. `standsOn()` words the state for the status bar and the panel.
- Commands that need something, as `Pop Latest Stash` needs a stash, name it as a `GitConcern`: repositories without it are not offered, one alone is taken, and where none has it git is asked once more and then it is said.
- For `REQ-13`, `detectBranchTicketMismatch()` knows a key by the tickets of the project or the active one: `maint-5.1` is none. The active ticket is the first of the keys offered for a message.
- For `REQ-10` (`Q7`), `git-blame-line` warns when the active file has unsaved edits (noting blame reflects saved disk lines) and distinguishes cursor lines past disk EOF from `"outside Git or untracked file"`.
- For `REQ-11` (`B9`), Tree View folder rows support `onMenu` keyboard context menus (`ContextMenu` / `Shift+F10` / right-click) for folder-level Stage, Unstage, and Discard (ADR 0010), and Graph commit file rows support `ContextMenu` / `Shift+F10` matching Ticket commit rows.
- For `REQ-12` (`Q6`), `Git.recentLog()` is asked for one commit more than is shown, which tells whether there are older ones. It passes `--topo-order --diff-merges=first-parent -M`, so what a merge brought in is listed too, and `Git.commitFile()` passes `-m -M --first-parent` on `diff-tree`: merge commits list and diff renamed files against parent 1. `commitLanes()` lays out the lines and `Git.ownChanges()` finds what the branch has and the other does not (ADR 0095); Graph commit rows omit `aria-expanded` when a commit has zero changed files.
- For `REQ-13` and `REQ-19` (`Q4`, `B2`, `B3`, `B10`), commit message drafts are unified in `repoMessages` keyed by canonical repo root (pruning only removed folders on live multi-root edits while clearing cleanly via `onWorkspaceFullReset` even when `GitPanel` is unmounted), header overflow `Commit` and `Draft Commit Message` operate on `currentRepo()`, Primary's `branchMismatch` and `docDrift` render inside the Primary repo section in multi-root mode too, shared-repo multi-root paths/drafts/Graph commit opens resolve across `repoTop` + `folderRoots`, and `gitRepos()` / `findReadOnlyBlockerForRepo()` fail closed when any sibling folder or `repoTop` encloses a nested read-only root.
- For `REQ-14`, `REQ-15`, and `REQ-16` (`Q5`, `Q7`, `B1`, `B4`, `C3-5`, `C3-6`), `openReview()` / `openComparison()` switch `state.centerView` back to `"editors"`, preserve `untitled:*` and Windows UNC/leading-backslash paths verbatim, and call `keepTab()` only after replacement is confirmed; `reviewFlow.close()` cancels pending/queued opens across workspace resets and live Secondary folder removal closes reviews targeting removed folders. Opening a read-only comparison from Source Control preserves sidebar focus for rapid arrow-key browsing while a bubble-phase shell `Escape` handler closes read-only comparisons unless focus is in a text input, editor, terminal, modal, or menu (ADR 0034), and remounting `EditorGroup`, `MarkdownLiveEditor`, or `PlanView` preserves connected external sidebar focus (`shouldPreserveExternalFocusOnMount`) rather than stealing focus; closing `ReviewView` while focus was inside it restores focus via `focusEditor()` onto the active editor or synchronously hydrated `Start` surface (never `document.body`), `onKey` guards IME composition (`isComposing` / `229`), and `focusCenterSurface()` scopes `.diff` focusables properly. Rendered Markdown diff styles live exclusively in `src/view/style.css` (removing the overriding inline `<style>` in `Review.tsx`) for 27-theme WCAG AA contrast, and CSV/TSV Table diff upgrades duplicate/blank col-0 fallback to LCS row alignment via `alignLines()` from `src/shared/lineDiff.ts`.
- For `REQ-17` and `REQ-18` (`Q8`, `B5`, `B6`, `B7`, `C3-3`, `C3-4`, `C3-8`, `C3-10`), `useGitMarks` checks the file's own `repoForPath(p)` without falling back to Primary for non-Git or newly-added secondary folders, requires an active `documents` entry matching `editor.getModel()`, and subscribes to `editor.onDidChangeModel`. `StatusBar.tsx` resolves `activeRepo` only from repos with non-null `status` and displays the workspace-wide `changedCount` pill with a multi-repo tooltip breakdown (`N in <Repo>, M total`). `refreshGit()` avoids redundant double polling of Primary, resets cleanly on `onWorkspaceFullReset` (alongside mounted `GitPanel` local disclosure state), skips folders removed mid-flight in `gitRepos()`, isolates per-repo status errors, and reacts to shared web-host `gitChanged` peer broadcasts (`Host.emitPeer`) so sibling tabs stay in sync across Git mutations.
- For `CTR-05`, `ERR-01`, `ERR-02`, and `ERR-10` (`C3-9`), `Git.spawn()` and `Git.dispose()` terminate active child trees via `taskkill /T /F` on Windows and `SIGTERM` -> `SIGKILL` escalation on POSIX, keep `proc` tracked until `proc.exited` settles, propagate `repository()` timeouts/disposal/missing-git/git errors instead of caching `null`, and reject `status()` after `dispose()`.

---

## 3. Contracts, Settings & Knobs

Feature-owned settings, UI toggles, constants (`KNOB-*`), and technical/safety boundaries (`CTR-*`). Cross-cutting contracts are linked below rather than duplicated.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | `git.viewMode` | `list` def, `tree` | Persisted in `localStorage`; toggles flat list vs compacted folder tree. |
| `KNOB-02` | `git.graphOpen` | `true` def, `false` | Persisted in `localStorage`; controls bottom Graph accordion open state. |
| `KNOB-03` | `review.layout` | `split` def, `inline` | Persisted per code format via `reviewLayoutKey("code")`; invalid falls back. |
| `KNOB-04` | `review.layout.md` | `rendered` def | `review.layout.markdown`: `"rendered"`, `"split"`, `"inline"`; invalid falls back. |
| `KNOB-05` | `review.layout.csv` | `table` def | `review.layout.csv`: `"table"`, `"split"`, `"inline"`; invalid falls back. |
| `KNOB-06` | Review diff filter | `false` def, `true` | Ephemeral `mdOnlyChanged` / `csvOnlyChanged` checkboxes hide unchanged rows. |
| `KNOB-07` | Ticket log scope | `active` def, `file` | Switches Ticket commits: ticket at work, the active one, the open file's (ADR 0126). |
| `KNOB-08` | Caps & timeouts | Module constants | `100` batch; `30s`/`120s`/`300s`; `20 MiB` out; `500` rows; `4M` cells; `300/400ms`. |
| `CTR-01` | Never-forced Git | ADR 0022 env/argv | No shell, force, rebase or hard reset; `GIT_TERMINAL_PROMPT=0`, `LC_MESSAGES=C`. |
| `CTR-02` | Arg & ref safety | Strict validators | `--literal-pathspecs`, `--`, `--end-of-options`, branch/range/SHA/stash/path checks. |
| `CTR-03` | Repo confinement | Workspace & `realTop` | `resolveGitForPath`, `resolveRepoTarget`, `resolveRealPath` (depth<=40), `rejectRoot`. |
| `CTR-04` | Lossless parsing | Porcelain v2 & `-z` | Preserves spaces, leading spaces, UTF-8, quotes & C/octal escapes (`unquoteGitPath`). |
| `CTR-05` | Serial & dispose | Per-folder FIFO | `this.last` serializes all but fetch/push; `dispose()` kills `active` procs & blocks new. |
| `CTR-06` | Discard backup | `alone` + `keep` | Serializes w/ saves; `History.keep` before `restore --worktree`; aborts on fail. |
| `CTR-07` | Review XSS guard | `DOMPurify` config | Forbids active/media/SVG/form tags & `style`/`src`/`data-*`; blocks link nav; escapes FM. |
| `CTR-08` | ReviewFlow FSM | `reviewFlow()` | Serial open queue, silent compare replace, prompt over actionable, re-entry locks. |
| `CTR-09` | Git backend RPC | `BackendApi` (26) | All `git*` methods in `src/shared/protocol.ts` routed by workspace/repo target. |
| `CTR-10` | A11y & 27-theme AA | ARIA + `>=4.5:1` | Shape-distinct gutter marks, `tree`/`status`/`alert` ARIA, keyboard menus, 27-theme AA. |
| `CTR-11` | Public hygiene | `AGENTS.md` | No work STARLIMS code, deployment hosts, staff names, transcripts, or credentials. |

**Cross-cutting links:**
- Multi-root repository discovery, shared-repo read-only locks, `git.reposOpen`, and repo filter (`REQ-12`, `KNOB-06`, `KNOB-07`, `CTR-07`): [Multi-Root Workspaces](multi-root-workspaces.md)
- Character encoding decoding/binary sniffing (`decode`, `looksBinary`), CRLF/LF preservation, and Monaco editor lifecycle: [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)
- File watcher coalescing, `changingOnDisk`, atomic writes, `holdsRoot`, and OS trash: [Explorer & Workspace Files](explorer-and-workspace-files.md)
- Status bar service-first order, Activity Bar badges, MenuBar, QuickPick, `CenterTabStrip`, and `choose()` modals: [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)
- Local history SQLite storage, `History.keep` unlimited backup retention, and pruning: [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md)
- Shared `BackendApi` / `WorkspaceGitRepo` / `GitGraphCommit` types: `src/shared/protocol.ts`
- Design precedents, Solid 2.0.3 idioms, Codicons, and 27-theme WCAG AA contrast rules: [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), `.agents/skills/ssl-studio-ui-standards/SKILL.md`

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and invalid-input / error-recovery paths (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | No ws / loading | Clears & polls | Resets status/repos/failure; shows `"Asking git…"` until first reply. |
| `STATE-02` | Not a Git repo | Init CTA shown | `status === null`; hides branch/Graph; auto-detects later `git init` or `.git` loss. |
| `STATE-03` | Unborn HEAD | `initial` badge | 0 commits: unstages via `rm --cached`, Graph empty msg, `headSha()` is `null`. |
| `STATE-04` | Detached HEAD | Short SHA label | `detached: true`; shows 7-char OID; switching local branch re-attaches HEAD; `REQ-34`. |
| `STATE-05` | Clean repo | No changes hint | Shows `"No changes detected."`, expands Graph (`tall`), commit blocked. |
| `STATE-06` | Merge conflicts | `Merge Changes` | Listed w/ `!`, blocks commit, not staged in bulk while marks are left; a row opens it at them. |
| `STATE-07` | Staged + unstaged | Dual-section file | Staged diff compares HEAD..index; unstaged & marks compare index..live; discard->index. |
| `STATE-08` | Async poll races | Drop stale reply | Guards `asking`, `showingChange`, `commitDiffReq`, `stale` & `suppressedTreeVersion`. |
| `STATE-09` | Review lifecycle | Single-slot FSM | Tracks `edited` version id, guards target tab close, cleans up on workspace switch. |
| `STATE-10` | Scale & diff caps | Bounded render | Caps change lists (`500`), CSV diff (`500`), diff chars (`60k`), & DP->Myers (`4M`). |
| `ERR-01` | No git / status err | Alert banner | Shows `role="alert"` `gitFailure` & Output `git` error; isolates multi-repo errors. |
| `ERR-02` | Timeout / cap hit | Kill & unjam | Kills child at `30s`/`120s` or stdout cap (`status` included); FIFO queue continues. |
| `ERR-03` | Commit hook fail | Show git stderr | Surfaces `"Not committed. git said: …"`, preserves message draft, refreshes status. |
| `ERR-04` | Backup write fail | Abort discard | `History.keep` error leaves tracked file untouched (`copyNotKept`); untracked trashes. |
| `ERR-05` | Binary / bad SHA | Notify / `null` | Refuses binary/UTF-32/oversized diffs & bad SHAs cleanly without broken views. |
| `ERR-06` | Read-only repo | Fail closed | Hides/disables mutations, filters menu, blocks Review Accept; backend denies RPCs. |
| `ERR-07` | Flag / path inject | Reject upfront | Rejects `-*` refs, `..`, `@{`, `.lock`, bad stash refs, NULs, `\`, drive/escape paths. |
| `ERR-08` | Web-host trash | Hidden / notice | Browser host omits untracked trash actions & notifies upfront; tracked discard works. |
| `ERR-09` | Review accept fail | Stay open + alert | Keeps ReviewView open w/ user's edits and error banner; retry or reject safely. |
| `ERR-10` | Disposed Git/model | Clean stop | Kills running git procs, rejects new spawns; stops gutter mark timers/draws safely. |
| `ERR-11` | Remote fails | Says why | Sign-in, no answer, refused: git's words, never with a password; nothing here has changed. |

---

## 5. Design Deltas

Append-only log of changes from the initial design.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-03` | Initial brownfield | — | Drafted from ADRs 0022/0032/0009/0056, code, and tests for Wave 2 assurance. |
| `2026-12-03` | Confirmed Q1–Q8 | Draft & Q1–Q8 | Promoted post-ADR 0022 local Git features; locked Q1–Q8 intent & B1–B12 fixes. |
| `2026-12-03` | Pass 1 QA ratchets | D1–D6, T1–T3 | Fixed narrow MD stack, web bulk discard note, blame EOF, shared stagedOutside & submodules. |
| `2026-12-03` | Pass 2 QA ratchets | D7–D8 | Wrapped `.diff-sides`/`.diff-size` on narrow viewports; isolated multi-repo overflow init CTA. |
| `2026-12-06` | Cycle 2 QA ratchets | C2-D1–D10 | Fixed RO/shared repos, Review/Start/MD/Plan focus, async staleness, Solid resets, merges & kill. |
| `2026-12-13` | Cycle 3 QA ratchets | C3-1–C3-P2-4 | Fail-closed scan, RO TOCTOU, peer gitChanged, Review close/UNC, Cmd+Enter, reset & isolation. |
| `2026-12-22` | Whole ticket key | Text contained in | `RGT-10` no longer finds the commits of `RGT-101` (ADR 0065). |
| `2026-12-23` | Named branches | Merge not found | `RGT-10-expiry-check` is `RGT-10`'s; adding a key puts the cursor in the message. |
| `2026-12-23` | Long paths | Left out unseen | Git on Windows is told of paths over 260 characters, which it passed over (0071). |
| `2026-12-24` | Remote Git | Local only | Fetch, pull and push when asked, with the machine's git and sign-in (ADR 0022). |
| `2026-12-24` | Last commit | No rewriting | It can be amended or undone while no remote has it (ADR 0022). |
| `2026-12-25` | Rows that return | Still chosen | A row that went and came back is not one of the chosen: a discard is for what was chosen now. |
| `2026-12-25` | Several files | One row at a time | `Shift` and `Ctrl` choose several; stage, unstage, discard and copy take all (ADR 0084). |
| `2026-12-25` | Nothing staged | A notice only | `Ctrl+Enter` asks whether to stage everything and commit (ADR 0084). |
| `2026-12-25` | New file | Compared to nothing | A file git does not follow yet opens itself, ready to be edited (ADR 0084). |
| `2026-12-25` | Comparison | No way to the file | `Open file` goes to it, at the line the cursor is on. |
| `2026-12-25` | Added or gone file | Half of it empty | It is shown inline, and an empty side counts no line. |
| `2026-12-25` | Every row | `Ctrl+A` did nothing | `Ctrl+A` chooses all; `Ctrl` with a click leaves one out (ADR 0084). |
| `2026-12-25` | Offered tickets | By name of file | First the one that most files are for; three at most, none without a change. |
| `2026-12-25` | Ticked points | The box dropped | A rendered comparison draws the box of a point, so what was ticked can be seen. |
| `2026-12-25` | First change | The top | A rendered comparison opens at the first change, also when the document has properties. |
| `2026-12-25` | Narrow rows | A click lost | The strip beside a row's buttons belongs to the row: a click there opens the comparison. |
| `2026-12-25` | Counts compared | Twice, with noughts | Rendered documents and tables count what changed once, and leave out what is none. |
| `2026-12-25` | Message box | Two lines high | It grows with the message. |
| `2026-12-25` | Branches | Switched only | They are made and merged here, from the list the branch's name opens (ADR 0085). |
| `2026-12-25` | Conflicts | Settled elsewhere | The file opens at both sides, and a word over them takes one or both (ADR 0085). |
| `2026-12-25` | Unsaved at commit | Left out unsaid | A commit asks about files that are not saved, and stages again what it saves. |
| `2026-12-25` | Stash | All known files | New files or chosen files can go along, and it says what stays behind. |
| `2026-12-25` | Offered tickets | Three by chance | Where many tickets stand alike none is offered but the one that is worked on. |
| `2026-12-25` | Commit button | Gone under mouse | A filled button that cannot be used keeps its colour while the mouse is on it. |
| `2026-12-25` | Giving a merge up | Staged work gone | What was changed beside the merge stays, staged or not. |
| `2026-12-25` | No marks from git | Called settled | A binary or UTF-16 file in conflict is staged on purpose, by its own row. |
| `2026-12-25` | Stash of a file | Took staged ones | What is staged of other files stays staged; a renamed file goes whole. |
| `2026-12-25` | One side, whole | In the terminal | A file without git's marks asks which side it is to be, and is staged so (ADR 0085). |
| `2026-12-25` | Git in a terminal | Seen on focus | Git's own files are watched, so a commit in a terminal shows at once (`REQ-01`). |
| `2026-12-25` | Rendered review | Sides not level | What was added has as much room across from it, and changed front matter is in sight. |
| `2026-12-25` | Part of a change | Whole files only | One change or the selected lines are staged or taken out from the diff (ADR 0087). |
| `2026-12-25` | Diff after commit | Stayed as it was | It shows what differs now, or that nothing does any more. |
| `2026-12-25` | Long lines in a diff | Never wrapped | They follow the editor's setting and `Alt+Z`, and the change is in sight. |
| `2026-12-25` | Merge's message | Untrue of some | It says how many files are in conflict, and opens one with marks first. |
| `2026-12-25` | Binary in conflict | A question only | Its page says whose side is in the folder and offers both. |
| `2026-12-25` | Settled notices | Piled up | One at a time, gone once the file is staged or another is in front. |
| `2026-12-25` | Shift with a click | Marked the words | It chooses rows, and marks no text. |
| `2026-12-25` | Graph | Half the panel | Its upper border can be dragged; the height is remembered, a double click resets it. |
| `2026-12-25` | Beside a diff | Another file's | Outline and properties of a file that is not the one compared are not shown. |
| `2026-12-25` | Turnover list | By hand | Files changed since a tag, with the tickets their commits name (ADR 0087). |
| `2026-12-25` | Tags | In the terminal | A tag is made, deleted and pushed here, by itself (ADR 0091). |
| `2026-12-25` | One commit | Whole branches | A commit of another branch is brought over with its message and author (ADR 0091). |
| `2026-12-25` | Revert a commit | Terminal only | In a commit's menu, the panel's menu and the palette; staged and looked at before it is committed. |
| `2026-12-25` | Commit button | Dimmed when unstaged | Lit where a click asks whether to stage and commit; its title says so. |
| `2026-12-25` | Files since a tag | Since they parted | Only what differs from the release itself; without tickets that were reverted since. |
| `2026-12-25` | A step under way | Merges only | A cherry-pick or revert is named, has its message in the box and can be given up. |
| `2026-12-25` | Version branches | Taken for tickets | `maint-5.1` is no ticket `MAINT-5`: a key is one that the project uses. |
| `2026-12-25` | Older commits | 25 and no more | The graph says that there are older ones and brings them; all files of a commit are listed. |
| `2026-12-25` | Date ahead | Called "now" | A commit whose date is still to come is shown with its date. |
| `2026-12-25` | Last conflict | Keyboard nowhere | Staged, it leads to the message in Source control, ready for `Ctrl+Enter`. |
| `2026-12-25` | Long branch names | Cut, count gone | In the status bar the name shortens with `…`, and the number of changes stays. |
| `2026-12-25` | Offered tickets | Active one last | The ticket that is worked on is the first of the keys offered for a message. |
| `2026-12-25` | Conflict, file open | No side offered | The words over it are asked for again once the keyboard has left; before, only a click brought them. |
| `2026-12-25` | Conflict again | Stayed in Live | After a merge given up and made again, a document is shown as text again. |
| `2026-12-26` | Stash, new files | Copied only | They leave the folder, and come back with it. |
| `2026-12-26` | Drop a stash | Only in a terminal | The question names it, and the notice after it has Undo (ADR 0093). |
| `2026-12-26` | Fetch | In a menu only | It is a button in the heading of the graph. |
| `2026-12-26` | Accept all | One place at a time | One side for every place of a file, as one step of undo (ADR 0093). |
| `2026-12-26` | Pull while merging | Offered | It is offered again when the merge is committed or given up. |
| `2026-12-26` | Repository's name | Cut to a letter | It is whole. The branch gives way to it. |
| `2026-12-26` | After a stash | One change per file | All open files together are one change of the tree: 9 s became less than one. |
| `2026-12-26` | Two stashes at once | Dropped the new one | What git took is looked at, and put back when it is not the one that was shown. |
| `2026-12-26` | Stash, file is here | Git's raw status | It names the new files that did not come back, and that the stash is kept. |
| `2026-12-26` | Ahead and behind | Only `Pull 1` | The row of a repository says both when both are due. |
| `2026-12-26` | Lanes in the graph | First parent only | Commits a merge brought are in the list, each on its own line (ADR 0095). |
| `2026-12-26` | What a branch has | Commit by commit | A row over the graph has all that main does not have, file by file (ADR 0095). |
| `2026-12-26` | Labels of a commit | Three, cut short | All are there. A branch and its remote at one commit are one label (ADR 0095). |
| `2026-12-26` | How a merge is made | Moved on, unsaid | A merge commit or just moving on is asked, unless git is set to one of them (ADR 0096). |
| `2026-12-26` | Branch of a remote | Not in the list | It is listed under the local ones, and made here by going to it (ADR 0096). |
| `2026-12-26` | Sides of a conflict | Both texts whole | The row's menu shows the current and the incoming changes, each against the common text (0096). |
| `2026-12-26` | Merge, hook says no | “Not merged” | It says that the merge is there and staged, and only not committed (ADR 0096). |
| `2026-12-26` | Commit to choose | Lost in a merge | One's own commits are in the list, however many a merge brought. |
| `2026-12-26` | Settled, not staged | “in conflict” | The row has a tick until it is staged. |
| `2026-12-26` | Ticket of a commit | A closed one | Tickets that are done are offered only when the commit is about them. |
| `2026-12-26` | A tag's message | Only a name | It is asked after the name and may be left empty. Its words are kept as written (ADR 0099). |
| `2026-12-26` | Side of a file | Asked unseen | What the other side changed can be looked at from the question itself (ADR 0099). |
| `2026-12-26` | Accept all both | Place by place | It is in the row's menu and in the palette, beside current and incoming. |
| `2026-12-26` | A stash is dropped | “In no commit” | The question says what may be lost with it. Its changes may well be committed by then. |
| `2026-12-26` | Said aloud | No “merging” | The branch button says what is begun. A button for ten chosen files says ten files. |
| `2026-12-27` | Commit and push | A notice each time | The list and the branch's count show it. A push of nothing is still said (ADR 0103). |
| `2026-12-27` | Branch, large text | One letter | The name keeps room for eight; the buttons go to a line below. |

---
| `2026-12-27` | Files chosen | Let go by a save | Stay chosen while the list is read again; one that was gone and is back is not chosen. |
| `2026-12-27` | Next change | Scrolling only | Arrows in a comparison's head, `Alt+F5` and `Shift+Alt+F5`, also in an open file. |
| `2026-12-27` | New file's difference | Red line, one too many | The empty line of an empty text is neither shown as taken out nor counted. |
| `2026-12-27` | Staging a document | Not offered rendered | `Stage change` is there in each layout, and shows the two side by side to choose from. |
| `2026-12-27` | Doc readiness | Box over the message | One quiet line under the commit: its plan, spec and open ticket, and what is broken in it (0108). |
| `2026-12-27` | Merge a branch | Local ones only | A remote's too, as last fetched, and one that has gone on there since the one of here. |
| `2026-12-27` | Review a branch | After a switch | `Git: Review Branch…` shows all it brings, file by file, as the graph's first row. |
| `2026-12-27` | Commit by command | Not there | `Git: Commit` and `Git: Stage All Changes` do what the panel's buttons do. |
| `2026-12-27` | Commit message | Read after staging | The words are those of the moment the commit was asked for. |
| `2026-12-27` | Changed in a merge | Said nothing | A file that was changed after the merge staged it is named, and staged if wanted. |
| `2026-12-27` | Staging that fails | Committed without | There is no commit when git did not take a change that belongs in it. |
| `2026-12-27` | Review Branch | Of the first alone | Shows a branch of the repository that was chosen, and its row gets the keyboard. |
| `2026-12-27` | Main called develop | "Brings nothing" | Held against the branch that is checked out; what cannot be told is said. |
| `2026-12-27` | Change to change | Stuck in a table | Goes on in tables, in the reading view, and past the first 500 rows of a comparison. |
| `2026-12-27` | Branch looked at | It opened each time | Its row opens and has the keyboard once, when it is asked for. |
| `2026-12-27` | Follows no branch | Nothing was offered | "Merge Branch…" has what the remote has of it, and Pull says so. |
| `2026-12-27` | Main called `develop` | The remote's counted | The one here counts too, as with `main`. |
| `2026-12-27` | Long tables | All above was drawn | The rows around a change are; "Show more" stands above and below. |
| `2026-12-27` | A script's papers | Letters in a name | Whole words of a paper's name make the script's. |
| `2026-12-27` | Main, no upstream | "No such branch" | Held against the remote's one of its name; without one it says so. |
| `2026-12-27` | Pull, follows none | Named an empty way | "Merge Branch…" is named only when the remote's one has something new. |
| `2026-12-27` | Publish | "Not on a remote" | Where the remote has one of that name it says so, and "Pull" goes on from there. |
| `2026-12-27` | Open row of the graph | Folded when redrawn | It stays open or closed as it was left. |
| `2026-12-27` | Settled conflict | Stayed raw text | A document, table, chart or script has the view back that it had (ADR 0110, `REQ-26`). |
| `2026-12-27` | Fetch, other branch | Nothing new | It says which branches and tags came, also when none is for the current one (`REQ-21`). |
| `2026-12-27` | Stashes | In the palette only | A row under the changes says how many; it opens to their messages (`REQ-09`). |
| `2026-12-27` | Typing after a save | Into a table's cell | A settled file has its view back once nothing of it is unsaved and no mark is left (`REQ-26`). |
| `2026-12-27` | Conflict in Blocks | Open box taken away | The view turns to text once the box that somebody types in is left (`REQ-26`). |
| `2026-12-27` | Which repository | All were offered | A read-only one is left out where nothing can be done in it. With one left there is no question. |
| `2026-12-27` | Asked about a stash | “stash@{0}” | The question has the stash's name, as its row has. |
| `2026-12-27` | A state delivered | Terminal only | “Git: Switch to Tag or Commit…” sets the folder to it, on no branch (`REQ-34`, ADR 0115). |
| `2026-12-27` | On no branch | Called a branch | Source control and the status bar say “On no branch”, with “Create branch…” (`REQ-34`). |
| `2026-12-27` | Unstage all | Under the pointer | It is a command as well, and is about the repository with staged files (`REQ-04`). |
| `2026-12-27` | Latest stash | In a list of steps | “Git: Pop Latest Stash” brings it back at once, from the repository that has one (`REQ-09`). |
| `2026-12-28` | Locked folder | No fetch, no pull | Fetch works; pull and switch ask first, and only move it on (`REQ-12`, ADR 0117). |
| `2026-12-28` | Several repositories | First, or in front | The one chosen in the panel stands first, and what is said begins with its name (`REQ-12`). |
| `2026-12-28` | Answers of git | Named for some steps | Merge, tags, stashes, revert and the others say the repository, too (`REQ-12`). |
| `2026-12-28` | Stage and commit? | Names some files | The question also names the changed files that stay out (`REQ-08`). |
| `2026-12-28` | Locked folder, graph | No Fetch, no switch | Fetch stands at its head, and an older commit's menu switches to it (`REQ-12`, ADR 0117). |
| `2026-12-28` | Changes in the way | Commit or stash them | A locked folder says which files, and to unlock it first (`ERR-06`, ADR 0117). |
| `2026-12-28` | Files in the way | Told four ways | Switch, pull, merge, cherry-pick, revert and stash name them, with their folders (`ERR-06`). |
| `2026-12-28` | Very many in the way | A wrong number | Git names only some of them, so it says "and many more files" (`ERR-06`). |
| `2026-12-28` | Unsaved, but locked | Saving was offered | It says that the text cannot be saved there and stays in the editor (`REQ-12`). |
| `2026-12-28` | A stash half back | Told as not back | Its new files are here by then: they are named, and the next pop is whole and ends the stash (`REQ-09`). |
| `2026-12-28` | Rebase stops halfway | Pull again, it said | It says how to go on in the terminal, or how to go back (`REQ-21`). |
| `2026-12-28` | No commit here yet | Commit them first | A merge or a pull names the file in its way; the first commits can be pulled (`REQ-21`). |
| `2026-12-28` | Above the folder | Commit it, it said | It says that such a file is not in this folder, and to open the repository (`ERR-06`). |
| `2026-12-28` | Folder of hundreds | A name made up | Git names the file in its way once for each of them, and cuts the last (`ERR-06`). |
| `2026-12-28` | Commit's subject | Read as git's words | A conflict is told as one, also where the subject speaks of overwriting (`REQ-31`). |
| `2026-12-28` | Old rebase | Pull named its end | A pull that is refused says nothing of a rebase that was left lying before it (`REQ-21`). |
| `2026-12-28` | Pull, not committed | Could not pull | A merge that a hook did not let be committed is told as staged (`REQ-21`). |
| `2026-12-28` | Put aside by git | Told as done | Changes that git put aside and that met others when they came back are told (`REQ-21`, `REQ-25`). |
| `2026-12-28` | Empty clone | Nothing new, it said | A fetch says what is to be pulled, and the button offers it (`REQ-21`). |
| `2026-12-28` | Staged, no commit | Commit it, it said | Unstage it and move it away: a commit of one's own would be a second history (`ERR-11`). |
| `2026-12-28` | Stash, subfolder | New files not seen | Git tells which are back, also links and files with other line ends (`REQ-09`). |
| `2026-12-28` | Note with commits | Called Agent note | It is headed `Commits (date)`; only what the agent wrote is an `Agent note` (`REQ-13`). |
| `2026-12-28` | Ticket changelog | The day in UTC | A commit has the day of this computer (`REQ-13`). |
| `2026-12-28` | Words of a conflict | Dead after one | They find their conflict where it stands now, and take nothing once it is settled (`REQ-26`). |
| `2026-12-28` | Order of changes | New files at the end | By path, folder by folder, new ones among the rest, as in VS Code (`REQ-01`). |
| `2026-12-28` | Rows of the list | Made anew each time | A row stays the same while its file is listed; a press on it is not lost (`REQ-04`). |
| `2026-12-28` | After Stage change | Keyboard on nothing | The comparison has the keyboard again, and a press too many opens nothing (`REQ-15`). |
| `2026-12-28` | Folder while pulling | Pulling, for ever | The step ends with what git said when a folder comes to the project meanwhile (`REQ-21`). |
| `2026-12-28` | Folder while at work | Git's answer lost | A commit, stash or tag is told of when a folder comes to the project meanwhile (`REQ-21`). |
| `2026-12-28` | Formula, compared | Marks inside, pieces | A formula is drawn whole and marked whole, also in a list or a callout (`REQ-15`). |
| `2026-12-28` | Long list of changes | Heads scrolled away | A group's head stays over its rows with its buttons, below its repository's (`REQ-11`, `REQ-19`). |
| `2026-12-28` | Commit brought over | Did not say from | Where a remote has it, git's line "(cherry picked from commit …)" is written (`REQ-31`, ADR 0126). |
| `2026-12-28` | Ticket at work | Three found three | One rule: the changed files', the active, the branch's, the one in progress (`REQ-13`, ADR 0126). |
| `2026-12-28` | Ticket commits | Active or open file | The ticket at work; the active one, where that is another, has a button (`REQ-13`, `KNOB-07`). |
| `2026-12-28` | Message of a stash | Active ticket | It begins with the ticket of the files that go into it, as for a commit (`REQ-09`, `REQ-13`). |
| `2026-12-28` | Number of a commit | Found nothing | It leads from the list of branches to that commit, as a tag's name does (`REQ-08`, `REQ-34`). |
| `2026-12-28` | File in two lists | Step in the inner | A step is done in the repository whose list the row stands in, or it is refused (`REQ-21`). |
| `2026-12-28` | Commit of all | Failed over one gone | What was asked about and is still changed is staged; what came since stays out (`REQ-05`). |
| `2026-12-28` | Nothing left | Git's own refusal | With nothing left at the answer there is no commit, and that is said (`REQ-05`). |
| `2026-12-28` | Removal in a folder | Unstage refused | What the last commit has of a folder with its own repository can be unstaged (`REQ-21`). |
| `2026-12-28` | Repository gone | Commit in another | Where it is taken out of the project meanwhile, nothing more is done, and that is said (`REQ-21`). |
| `2026-12-28` | Nested repository | Done in the outer | What is meant for one that is not open, or a file of it, is refused in plain words (`REQ-21`). |
| `2026-12-28` | Folder while staging | Commit held back | A commit goes on with git's newest list when a folder comes to the project (`REQ-21`). |
| `2026-12-28` | Other project opened | Pull asked on there | What was asked in the project before is not gone on with, also a pull before a push (`REQ-21`). |
| `2026-12-28` | File gone by a pull | Moved to the trash | It is said to be removed by git, and only where this step removed it (`REQ-21`). |
| `2026-12-28` | File gone before | Said at each step | That a file with unsaved text is gone from the disk is said once (`REQ-21`). |
| `2026-12-28` | Wait for git's list | Might be of before | Who waits has one asked for after their own step, however often others ask (`REQ-18`). |
| `2026-12-28` | A folder comes | Lists went blank | What git listed stays in sight until it has answered for the new folders (`REQ-18`). |
| `2026-12-28` | Two presses | Two commits | While a commit is being made a second press says so, and makes none (`REQ-05`). |
| `2026-12-28` | Words of a commit | Went with the list | They go as soon as git has made it; what was typed meanwhile stays (`REQ-05`). |
| `2026-12-28` | Tests of git steps | Action by action | `test/gitActionsTable.ts` has the right end of each; a new action gets a row (`REQ-21`). |
| `2026-12-28` | Second press at once | Staged nothing | After a part is staged, the button is back when the next change is known (`REQ-27`). |
| `2026-12-29` | Merge, at once | Did not ask which | It waits until git has said which repositories there are, and asks (`REQ-34`). |
| `2026-12-29` | Git on Windows | Slow to start | Each git opened a console of its own: half as long again. It has none now. |
| `2026-12-28` | Staged by a key | Went to the group | The next changed file has the keyboard, and one press too many opens nothing (`REQ-04`). |
| `2026-12-28` | Ctrl+Enter to commit | Lost after a command | It commits also right after a command from the palette (`REQ-05`). |
| `2026-12-28` | Message, a command | First blank was lost | Back in the message, a blank and a new line are typed at once (`REQ-05`). |
| `2026-12-28` | Branch chosen | List opened again | A second Enter does not open the list of branches once more (`REQ-08`). |
| `2026-12-28` | Change staged | Button had the keys | The text of the comparison has the keyboard, at the next change (`REQ-27`). |

## 6. Verification & Traceability

Verified `2026-12-13` via Cycle 3 deterministic suites (Bun `1.4.4`, `LC_ALL=C` alphabetical CI order), Solid 2.0.3 live mounts, and independent `qa-evaluator` (`PASS` on Pass 3; 4-pt + Split Warm & live 2-tab peer-sync Chromium check).

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/git.test.ts`, `test/gitStatus.test.ts`, QA live-ui |
| `REQ-02` | `PASS` | `unit` | `test/gitReviewAssurance.test.ts`, `test/git.test.ts`, `test/r6aAgentAndGitBackend.test.ts` |
| `REQ-03` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts`, QA live-ui |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/git.test.ts`, `test/r6cGitReviewHistoryDiff.test.ts` |
| `REQ-05` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/git.test.ts`, `test/sourceControlVsCode.test.ts` |
| `REQ-06` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts`, QA live-ui |
| `REQ-07` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `REQ-08` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `REQ-09` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `REQ-10` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `REQ-11` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts`, QA live-ui |
| `REQ-12` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts`, QA live-ui |
| `REQ-13` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts`, `test/agentGitReview.test.ts` |
| `REQ-14` | `PASS` | `unit, live-ui` | `test/gitReviewViewAssurance.test.ts`, `test/r6cGitReviewHistoryDiff.test.ts`, QA live-ui |
| `REQ-15` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts`, QA 4-pt live-ui |
| `REQ-16` | `PASS` | `state-machine, ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `REQ-17` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts`, `test/gitStatus.test.ts` |
| `REQ-18` | `PASS` | `unit, live-ui` | `test/gitReviewViewAssurance.test.ts`, `test/sourceControlVsCode.test.ts`, QA live-ui |
| `REQ-19` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `REQ-20` | `PASS` | `unit, contract` | `test/gitReviewAssurance.test.ts`, `test/r6aAgentAndGitBackend.test.ts` |
| `REQ-21` | `PASS` | `unit, live-ui` | `test/gitRemote.test.ts`, `test/gitReviewViewAssurance.test.ts`, looked at 2026-12-24 |
| `REQ-22` | `PASS` | `unit, live-ui` | `test/gitRemote.test.ts`, `test/gitReviewViewAssurance.test.ts`, looked at 2026-12-24 |
| `REQ-23` | `PASS` | `unit, live-ui` | `test/gitRemote.test.ts`, `test/gitReviewViewAssurance.test.ts`, looked at 2026-12-24 |
| `REQ-24` | `PASS` | `unit, live-ui` | `test/gitRemote.test.ts`, `test/gitReviewViewAssurance.test.ts`, looked at 2026-12-24 |
| `REQ-25` | `PASS` | `unit, live-ui` | `test/gitMergeAndStash.test.ts`, `test/gitReviewViewAssurance.test.ts`, looked at 2026-12-25 |
| `REQ-26` | `PASS` | `unit, live-ui` | `test/conflicts.test.ts`, `test/gitReviewViewAssurance.test.ts`, looked at 2026-12-25 |
| `REQ-27` | `PASS` | `unit, live-ui` | `test/stageParts.test.ts`, `test/gitReviewViewAssurance.test.ts`, looked at 2026-12-25 |
| `REQ-28` | `PASS` | `unit, live-ui` | `test/gitReviewViewAssurance.test.ts`, looked at 2026-12-25 |
| `REQ-29` | `PASS` | `unit, live-ui` | `test/filesSince.test.ts`, `test/gitReviewViewAssurance.test.ts`, looked at 2026-12-25 |
| `REQ-30` | `PASS` | `unit, live-ui` | `test/gitMergeAndStash.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `REQ-31` | `PASS` | `unit, live-ui` | `test/gitMergeAndStash.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `REQ-32` | `PASS` | `unit, live-ui` | `test/gitMergeAndStash.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `REQ-33` | `PASS` | `unit, live-ui` | `test/gitReviewViewAssurance.test.ts`, looked at 2026-12-27 in each layout and in open files |
| `REQ-34` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/branchesInTheView.test.ts`, looked at 2026-12-27 |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/gitReviewAssurance.test.ts` (12-row pairwise), QA reload live-ui |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/gitReviewAssurance.test.ts` (12-row pairwise), QA reload live-ui |
| `KNOB-03` | `PASS` | `pairwise, live-ui` | `test/gitReviewAssurance.test.ts` (12-row pairwise), `test/r6AgentGitSearch.test.ts`, QA live-ui |
| `KNOB-04` | `PASS` | `pairwise, live-ui` | `test/gitReviewAssurance.test.ts` (12-row pairwise), `test/r6AgentGitSearch.test.ts`, QA live-ui |
| `KNOB-05` | `PASS` | `pairwise, live-ui` | `test/gitReviewAssurance.test.ts` (12-row pairwise), `test/r6AgentGitSearch.test.ts`, QA live-ui |
| `KNOB-06` | `PASS` | `pairwise, live-ui` | `test/gitReviewAssurance.test.ts` (12-row pairwise), QA live-ui |
| `KNOB-07` | `PASS` | `pairwise, live-ui` | `test/gitReviewAssurance.test.ts` (12-row pairwise, `resolveTicketCommitKey`) |
| `KNOB-08` | `PASS` | `unit, contract` | `test/gitReviewAssurance.test.ts`, `test/r6aAgentAndGitBackend.test.ts` |
| `CTR-01` | `PASS` | `contract` | `test/gitReviewAssurance.test.ts`, `test/pass4LowsProcesses.test.ts`, `test/git.test.ts` |
| `CTR-02` | `PASS` | `contract, unit` | `test/gitReviewAssurance.test.ts`, `test/git.test.ts`, `test/r6aAgentAndGitBackend.test.ts` |
| `CTR-03` | `PASS` | `contract, unit` | `test/gitReviewAssurance.test.ts`, `test/r6aAgentAndGitBackend.test.ts` |
| `CTR-04` | `PASS` | `unit, contract` | `test/gitReviewAssurance.test.ts`, `test/gitStatus.test.ts`, `test/pass3LowsBackendProcesses.test.ts` |
| `CTR-05` | `PASS` | `state-machine` | `test/gitReviewAssurance.test.ts` (35-step FSM + dispose), `test/r6aAgentAndGitBackend.test.ts` |
| `CTR-06` | `PASS` | `unit, contract` | `test/gitReviewAssurance.test.ts`, `test/pass4MainLowsSearchGit.test.ts` |
| `CTR-07` | `PASS` | `contract, unit` | `test/gitReviewViewAssurance.test.ts`, `test/r6cGitReviewHistoryDiff.test.ts` |
| `CTR-08` | `PASS` | `state-machine` | `test/gitReviewAssurance.test.ts` (45-step FSM), `test/r6cGitReviewHistoryDiff.test.ts` |
| `CTR-09` | `PASS` | `contract` | `test/gitReviewAssurance.test.ts`, `test/r6aAgentAndGitBackend.test.ts` |
| `CTR-10` | `PASS` | `unit, live-ui` | `test/gitReviewViewAssurance.test.ts` (27-theme AA + CSS), `test/r9cCssLayoutA11y.test.ts`, QA 4-pt |
| `CTR-11` | `PASS` | `contract` | `test/gitReviewAssurance.test.ts` (public repo hygiene scan), QA audit |
| `STATE-01` | `PASS` | `state-machine, ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `STATE-02` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/sourceControlVsCode.test.ts` |
| `STATE-03` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/git.test.ts`, `test/gitStatus.test.ts` |
| `STATE-04` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitStatus.test.ts` |
| `STATE-05` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitStatus.test.ts` |
| `STATE-06` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitStatus.test.ts`, `test/r6cGitReviewHistoryDiff.test.ts` |
| `STATE-07` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/git.test.ts`, `test/gitStatus.test.ts` |
| `STATE-08` | `PASS` | `state-machine` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `STATE-09` | `PASS` | `state-machine, ui` | `test/gitReviewAssurance.test.ts` (45-step FSM), `test/r6cGitReviewHistoryDiff.test.ts` |
| `STATE-10` | `PASS` | `unit` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `ERR-01` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `ERR-02` | `PASS` | `unit, state-machine` | `test/gitReviewAssurance.test.ts`, `test/r6aAgentAndGitBackend.test.ts` |
| `ERR-03` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts` (pre-commit hook refusal), `test/git.test.ts` |
| `ERR-04` | `PASS` | `unit` | `test/gitReviewAssurance.test.ts`, `test/pass4MainLowsSearchGit.test.ts` |
| `ERR-05` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/r6aAgentAndGitBackend.test.ts` |
| `ERR-06` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts` |
| `ERR-07` | `PASS` | `unit, contract` | `test/gitReviewAssurance.test.ts`, `test/r6aAgentAndGitBackend.test.ts` |
| `ERR-08` | `PASS` | `unit, live-ui` | `test/gitReviewAssurance.test.ts`, `test/gitReviewViewAssurance.test.ts`, QA web-host live-ui |
| `ERR-09` | `PASS` | `state-machine, ui` | `test/gitReviewAssurance.test.ts` (45-step FSM), `test/r6cGitReviewHistoryDiff.test.ts` |
| `ERR-10` | `PASS` | `state-machine` | `test/gitReviewAssurance.test.ts` (Git dispose), `test/gitReviewViewAssurance.test.ts` (model dispose) |
| `ERR-11` | `PASS` | `unit` | `test/gitRemote.test.ts` |

---

## 7. Open Questions & Ambiguities

*(Remove resolved items as decisions are confirmed and reflected above.)*

- None.
