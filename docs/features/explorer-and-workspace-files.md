# Feature: Explorer & Workspace Files

- **Status:** `Active`
- **Area:** `src/bun/{workspace,atomic,paths,serial,backend,system,index,web}.ts`, `src/bun/git.ts` (`scanOwnRepositories`), `src/shared/{paths,fileGlob,fileKind}.ts`, `src/view/panels/{Explorer,explorerMenu,explorerMoves}.*`, `src/view/{FileMark,fileIcon,FilterBox,state,commands,style.css}.*`
- **Last Verified:** `2026-12-13`
- **Related Docs:** [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0019](../adr/0019-a-file-is-written-back-in-what-it-was-written-in.md), [ADR 0021](../adr/0021-what-the-shell-does-to-files-it-does-without-loss.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md), [ADR 0051](../adr/0051-the-docs-panel-marks-a-document-by-its-kind.md), [ADR 0056](../adr/0056-multi-root-workspaces.md), [Multi-Root Workspaces](multi-root-workspaces.md), [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md), [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers browse, organize, create, rename, move,
copy, import, and delete project scripts, data sources, companion configs, and
working documents inside one or more workspace folders. Explorer & Workspace
Files provides the lazy-loaded VS Code-style file tree, Open Editors and
Outline accordion sections, OS drag-and-drop import, lossless file operations
that keep tabs/links/LSP/history in sync (ADR 0021), safety guards that prevent
accidental loss or root destruction (ADR 0009), atomic serialized disk I/O with
strict path and symlink confinement, recursive external-change watching, shared
path/glob/binary primitives, file/document icons, and the quiet ADR 0050
`FilterBox`.

**Non-goals (explicitly out of scope):**
- Owning multi-root folder membership (add/remove/reorder/Primary/alias),
  `.ssl-workspace` persistence, or fail-closed Read-Only folder policy
  (cross-linked to [Multi-Root Workspaces](multi-root-workspaces.md); this spec
  covers how Explorer renders and respects them).
- Owning character-encoding decoding/encoding (`src/bun/encoding.ts`), unsaved
  hot-exit (`src/bun/unsaved.ts`), Monaco/CodeMirror editing, save-conflict
  modals, or `FileView` rendering (cross-linked to
  [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)).
- Owning `Rows`/`RowMenu`/`Menu` shell infrastructure, `QuickPick`, global
  shortcut dispatch, or panel docking (cross-linked to
  [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)).
- Owning Workspace Search & Replace UI (`Search.tsx`), Git status computation
  (`src/bun/git.ts`), Local History SQLite storage (`src/bun/history.ts`), or
  project document indexing/refactoring (`src/view/projectDocs.ts`); only the
  underlying `WorkspaceFiles` primitives and Explorer hooks are covered here.
- Moving files between programs by the clipboard: outside the tree a cut is a
  copy, and files are on it only in the desktop app (ADR 0021).

---

## 2. Current Behavior

Observable, testable requirements backed by ADRs `0009`, `0021`, `0050`, `0051`,
`docs/VSCODE-AUDIT.md`, and confirmed user decisions (`Q1`–`Q7`, `F-12`, `F-13`).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Lazy directory tree | Mount / expand dir | 1 dir at a time, dirs first, `2` before `10`; no `UNLISTED`, symlinks & tmp files. |
| `REQ-02` | Open & preview file | Click / Enter / menu | Single-click/Space opens preview tab (or toggles dir); double-click/Enter keeps; open to side. |
| `REQ-03` | Row badges & marks | Render tree row | Shows `FileMark`, script size badge (`limits.bytes`), dirty dot, Git letter & dir notes. |
| `REQ-04` | Create file / dir | Menu / toolbar / cmd | `New file/folder…` expand dirs, refuse taken names; `New script/data source/class…` from a template. |
| `REQ-05` | Lossless rename | `F2` / menu / cmd | Renames (incl. `sub/x`, case-only); tabs, edits, expanded tree, clip, LSP, history & docs follow. |
| `REQ-06` | Safe move to trash | `Del` / menu / cmd | Scans refs & nested repos; danger confirm; closes clean tabs, keeps dirty open; desktop-only. |
| `REQ-07` | Cut, copy & paste | `Ctrl+X/C/V` / menu | Also with the system's file manager; a cut dims its row; paste moves, or copies as `… copy`. |
| `REQ-08` | Move to a folder | Drag / menu / cmd | A drop asks, `browsePath` picks (0097); moves via rename; blocks root, self, same-dir & RO drops. |
| `REQ-09` | External OS drop | Drop OS files | Imports `<=20 MB`: `.docx`/`.html`->`.md`, images, UTF-16/UTF-8/Win-1252 text; blocks bins. |
| `REQ-10` | Copy path & name | Submenu / palette | Copies whole path, project-relative path (native slashes), or name; notifies on clipboard error. |
| `REQ-11` | Explorer sections | Click / drag sash | Collapsible `Open editors` (`aria-current`), `Workspace`, & `Outline` (`FilterBox`), collapse all. |
| `REQ-12` | Subfolder scope bar | `browseFolder…` | Scopes tree to subfolder w/ `All files` back, rel path, open-ticket & folder search buttons. |
| `REQ-13` | Reveal in Explorer | Tab menu / palette | Clears incompatible scope, expands ancestors, opens Explorer & polls up to `2s` to focus row. |
| `REQ-14` | Tree state memory | Reload / switch ws | Remembers `tree:<wsKey>`, section folds & splitter heights; clean during selftest. |
| `REQ-15` | Context menus | Right-click / key | Sectioned menu w/ `Copy path`, `Reveal`, danger trash (desktop), SQL/doc/safe-Agent items. |
| `REQ-16` | Binary & img guard | Read / write / img | Detects images by ext & binaries by NUL sniff (`8000 B`); never reads/overwrites binaries as text. |
| `REQ-17` | External file watch | Disk change / peer | Coalesced `fs.watch` skips hidden/tmp/own writes; RPC edits reach peer tabs; dirty tabs flagged. |
| `REQ-18` | Live path hygiene | Create / move / del | `heldFromBefore` blocks reuse of paths w/ lingering tabs/unsaved edits; drops read-only caches. |
| `REQ-19` | System open/reveal | Explorer / FileView | Confines path & spawns OS open/reveal w/o shell (`open -R`, `/select,"…"`, D-Bus/xdg) & cmd. |
| `REQ-20` | Globs & path utils | Search / docs / UI | Shared `fileGlob` (commas, braces, `**`, escapes) & cross-platform `paths` (`plainFileError`). |
| `REQ-21` | Quiet `FilterBox` | `Ctrl+F` / menu | Hidden until asked or non-empty; blur hides empty; Escape clears text then moves focus below. |
| `REQ-22` | File & doc marks | Explorer / Docs/tab | `fileIcon`/`docIcon`/`FileMark` map compound exts (incl. SQL dialects) & doc kinds (`aria-hidden`). |

**Behavioral details:**
- For `REQ-01`, `WorkspaceFiles.list()` skips `UNLISTED` folders, `*.ssl-studio-tmp` temporary files, and symlinks (`!d.isDirectory() && !d.isFile()`, confirmed in Q5 to match `walk()` and avoid duplicate tree branches/cycles). `useListing()` uses Solid `reconcile(entries, "path")` so stable rows keep DOM focus and open child state across refreshes, loading newly opened folders immediately (`0ms`) while coalescing rapid `treeVersion` refreshes (`50ms`).
- For `REQ-04`, Command Palette exposes separate `"New file…"` (`new-file` / `explorerNewFile()`) and `"New folder…"` (`new-folder` / `explorerNewFolder()`) commands matching Explorer's toolbar and context menu (Q1), both filtering `focused()` against active `scopedFolder()` just like `newInTarget()` (B7). Multi-segment creates (`a/b/c.ssl`) and renames (`sub/moved.ssl`) expand every newly created intermediate ancestor folder below the view root so the target row stays visible and receives focus (B9).
- For `REQ-05` and `REQ-06`, Explorer delegates ticket files and ticket bundle folders with a ticket key to `renameTicket()` / `trashTicket()` so sibling folders and ticket references stay aligned. Non-ticket trash runs a pre-delete reference scan over Markdown path links (`backend.linksTo`), `[[wikilinks]]` (`backend.namesIn`), governing docs (`docsGoverningFile`), `.plan.json` `nodeDocs`, and ticket work groups, surfacing affected counts in the danger confirmation dialog (ADR 0009). For folders, Explorer also calls `backend.nestedRepos()` (`F-12`, Option B): a confined, read-only, bounded breadth-first scan (`scanOwnRepositories`, `NESTED_REPO_SCAN_LIMITS` depth `12`, `2000` entries, `20` repos; never follows symlinks, skips `node_modules`/`.ssl-studio`/`.hutch`, does not descend into a found repo, never scans roots or files; an unreadable folder marks the scan incomplete) whose result the dialog names explicitly (`library is a Git repository of its own (.git)` or `contains N nested Git repositories (a/.git, b/.git, c/.git and M more)`). A truncated or failed scan says the check could not look through the whole folder instead of implying an all-clear. Confirming still trashes the folder: `backend.api.trash()` does not refuse nested repos, while `gitDiscard` keeps refusing a folder that is or encloses its own repository (`Git.follows()` → `containsOwnRepository`, C3-4) and every mutating workspace operation (`write`, `writeBytes`, `writeImage`, `create`, `rename`, `copy` source or target, `replace`, `trash`, `gitDiscard`, `exportDocx`, `importDoc*`, `saveWorkspaceAs`) refuses any `.git` metadata path centrally via `WorkspaceCollection.assertWritable()` / `assertNotGitMetadata()` and `WorkspaceFiles` — checked both before and inside `Serial` locks, lexically and through resolved/dangling symlinks, honoring macOS APFS case-folding and Win32 trailing dots/spaces (`D5`–`D8`). In the browser host (`!inApp`), `Move to trash` is omitted from Explorer's context menu and `Delete` / palette trash exits immediately with a clear desktop-only notice before running the impact scan or opening the confirmation dialog (Q2).
- For `REQ-07` and `REQ-08`, `copyName()` inserts `" copy"` (then `" copy 2"`, ...) before the first non-leading dot for files (preserving compound extensions like `.plan.json`, `.spec.md`, `.env`) and at the end for folders (`v1.2 notes copy`). Copying a file or folder containing unsaved open edits copies disk contents and notifies the user (ADR 0021). Both `rename()` and drag-drop `moveInto()` retarget `clip()` via trailing-separator-safe `retarget()` (B2, B6).
- For `REQ-07`, the desktop app puts what is cut or copied on the system's clipboard as files (`src/bun/fileClipboard.ts`: `CF_HDROP` on Windows, `NSPasteboard` on macOS, `xclip` or `wl-clipboard` on Linux), and a paste takes what was copied last (`pastedFromOutside()`). A cut is offered outside as a copy; files from outside are copied byte for byte and their originals stay. `copyFromClipboard` takes only paths the backend has just read from the clipboard.
- For `REQ-09`, external OS file drops (`importExternalFiles`) sanitize filenames via `sanitizeDropName()` (stripping control chars, illegal path chars, edge dots/spaces, and reserved `.ssl-studio-tmp` suffixes, B8), auto-deduplicate collisions via `copyName()` + `backend.sizes()` (up to 50 attempts), check `heldFromBefore()`, convert `.docx` via `backend.importDocxBytes()` and `.html`/`.htm` via `htmlToMarkdown()` to `.md` (Q4), write images via `backend.writeImage()`, decode text via `decodeDroppedText()` (UTF-16 BOM/unmarked -> fatal UTF-8 -> Windows-1252), and reject other binary files with `NOT_DROPPABLE`.
- For `REQ-11`, `Explorer` has collapsible `Open editors` (lightweight list with `aria-current="true"` on the active row, dirty dots that swap to `×` on `:hover` and `:focus-visible`, close buttons, read-only locks, and `Save all` / `Close all` actions, Q7/B10), `Workspace` tree (`New file`, `New folder`, `Refresh`, `Collapse all` / `Expand top-level` with 2-stage multi-root collapse), and `Outline` (ADR 0050 `<FilterBox>`). Section and scope-bar action buttons use square icon-button sizing (`var(--target)` / `20px`, B4).
- For `REQ-15` and `REQ-19`, Explorer context menus include `Reveal in File Manager` for files, folders, and root rows (including read-only ones), mirrored by Command Palette `"Reveal in File Manager"` (`reveal-in-file-manager`) and `File → File Actions` (Q3). `"Attach to Agent"` is shown only for non-binary files passing `isAllowedContextPath()` against their owning root (hiding `.env` and other dotfiles, Q6).
- For `REQ-16` and `REQ-22`, `imageType()` recognizes `png`, `jpg`, `jpeg`, `gif`, `webp`, `bmp`, `ico`, and `avif` (SVG is text). `looksBinary()` treats NUL bytes within `SNIFF_BYTES` (`8000`) as binary while allowing UTF-16 with BOM (except UTF-32 BOMs, UTF-16 NUL code units `00 00`, or truncated odd-length UTF-16) and unmarked ASCII-heavy UTF-16 (`>=4` bytes, NULs on one side only, `>=40%` NULs). `WorkspaceFiles.write()` refuses image paths unconditionally and refuses binary bytes unless `asText === true` (ADR 0021). `fileIcon.ts` maps `.ddl`, `.pks`, `.pkb`, `.pls`, `.pgsql`, and `.mysql` to `"data"` alongside `.sql`/`.ds`/`.ds.txt`/`.csv`/`.tsv`/`.tab` (Q6; Wave 3 `.tab`).
- For `REQ-17` in the shared web host, every RPC file mutation (`write`, `create`, `rename`, `copy`, `writeImage`, `trash`, `gitDiscard`, imports, exports) emits `fileChanged` to the other browser tabs only through the explicit `Host.emitPeer` channel (the calling socket is skipped, so no self-echo, C3-3). Watcher-driven `fileChanged` always goes through plain `emit` to every tab, including the tab whose `openFolder`/`addWorkspaceFolder` RPC created the watcher (C3-3b).
- For `REQ-17`, `WorkspaceFiles.watch()` guards callbacks against stale/disposed watcher handles (`this.watcher !== watcher`, B5), coalesces rapid same-path OS duplicates (`30ms` batch cleared on `close()`), skips `UNLISTED`/`*.ssl-studio-tmp` (except `.git` rename) and own writes (`1.5s`, covering `write`, `writeBytes`, `writeImage`, `create`, `rename`, and `copy`, B5), and delivers `fileChanged` to `fileChangedOnDisk()`, which coalesces `treeVersion` bumps across bursts (`60ms`, B11) while reconciling open tabs and LSP immediately.
- For `REQ-17`, the system does not tell of every change where Linux has no file watch left (one user has a limited number, one for each folder) or where a drive takes none. `WorkspaceFiles.unwatched` holds the reason, also where only a part of the folder is refused, and `Workspace.unwatched` names each such folder with it (`{ folder, why }`). The window says it once for each project, and Output has the reason. Each time the window gets the focus, `src/view/unwatched.ts` asks for a look (`watchAgain`): the backend asks the system for its watches once more, compares the date and the size of every file with the last look (`WorkspaceFiles.changedSince()`), and sends `fileChanged` for each that changed, came or went. So the open tabs and the language server hear of it as from a watcher, also of a script that is not open. The Explorer reads its folders again too, as a folder without a file is in no such list.
- For `REQ-17`, a project folder that another program removes or replaces is known by which folder it is on the disk and by whether its watch ended, never by a date (`WorkspaceFiles.wasReplaced`). The backend tells of it with `folderReplaced`, and not of the files in it, and starts the language server anew ([ADR 0127](../adr/0127-a-replaced-folder-starts-the-language-server-anew.md)). The open files in it, the Explorer, the settings, the call graph and the plans read it again.
- For `REQ-17`, a project folder that was opened by a link is followed when another program turns the link: `WorkspaceFiles.follow()` asks where it leads once the folder counts as replaced, and the containment check, read-only folders, history and git go by that. A link that stands where a folder stood is not followed ([ADR 0131](../adr/0131-what-another-program-does-with-folders-is-followed.md)).
- For `REQ-17`, of a folder within the project that came, went or got another name, `fileChanged` says so (`folder`: whether one is there now, and one with scripts). The language server forgets what was in it and reads what is there, and the call graph says that scripts changed.

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). App-wide settings UI,
multi-root folder management, encoding details, and shell chrome live in
sibling specs linked below.

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | Open Editors state | `open` def, `120px` | `explorer.openEditors` + `.h` clamped `56..360` (`resizeOpenEditorsHeight`). |
| `KNOB-02` | Workspace fold | `open` def, `closed` | `explorer.workspace` persisted; auto-opens on reveal, scope, or new file/dir. |
| `KNOB-03` | Outline fold/size | `open` def, `210px` | `explorer.outline` + `.h` clamped `80..480`; ADR 0050 `FilterBox` via menu/`Ctrl+F`. |
| `KNOB-04` | `tree:<wsKey>` | `[]` (JSON paths) | Persisted expanded dirs; sanitized by `openFolders`; disabled during selftest. |
| `KNOB-05` | `limits.bytes` | `51200` (50 KB def) | Drives Explorer script size badge (`near` / `over`) via `houseStyle.level()`. |
| `KNOB-06` | `attachmentsFolder` | `""` (`docs/attach`) | Destination folder for images extracted from `.docx` files dropped into Explorer. |
| `KNOB-07` | Explorer shortcuts | `F2`, `Del`, `X/C/V` | `Ctrl+Shift+E`, `Shift+F10`/`ContextMenu`, arrows, `KeyX/C/V` layout fallback, `700ms` typeahead. |
| `KNOB-08` | Caps & timeouts | Module constants | `20 MiB` read/img/drop; `8000 B` sniff; `20k` files; `10s` `quietMs`; `30ms` watch; `40` link. |
| `KNOB-09` | `UNLISTED` & tmp | 6 dirs + suffix | `.git`, `node_modules`, `.ssl-studio`, `.hutch`, `dist`, `build`, `*.ssl-studio-tmp` hidden. |
| `KNOB-10` | Drag MIME & effect | `DRAG_TYPE` pairs | `explorer-row` (`copyMove` -> `move` on dir); OS `"Files"` (`copy` on dir). |
| `CTR-01` | Path confinement | `inside()` + real | Lexical vs opened `root` + `resolveRealPath()` blocks escapes, dangling links, loops & siblings. |
| `CTR-02` | Atomic disk write | Temp + `rename` | `.pid.<hex>.ssl-studio-tmp` (`O_EXCL`, `O_NOFOLLOW`), keeps mode/ACL, Win retry, cleans temp. |
| `CTR-03` | Symlink & hardlink | `landing` + `linked` | Writes follow internal symlinks; hard links (`nlink>1`) write in place serialized by `dev:ino`. |
| `CTR-04` | Serial write locks | `Serial` + `held` | Per-`fileKey` FIFO (`writes`), waits for folder saves (`quietMs`), isolates failures per caller. |
| `CTR-05` | Root & `.git` guard | `holdsRoot` + `.git` | Refuses root/ancestor mutations & all mutating/copy ops on `.git` metadata incl. symlinks/locks. |
| `CTR-06` | No-overwrite ops | `lstat` + `wx`/cp | `create`/`rename`/`copy` verify `source`, refuse taken/dangling targets, never leave orphan dirs. |
| `CTR-07` | Binary/image RPC | `imageType` + cap | `image`/`writeImage` validate ext & `20 MiB` pre-decode; `write` blocks imgs & bins (`!asText`). |
| `CTR-08` | XDG app dirs | `resolveDirs()` | `XDG_*_HOME` win everywhere, else Win `APPDATA`/`LOCALAPPDATA` or POSIX `~/.config`/`.local`. |
| `CTR-09` | Context path guard | `isAllowedContext…` | Rejects non-string, empty, NUL, abs/drive paths, `..`, and any dot-prefixed segment. |
| `CTR-10` | Glob & ReDoS guard | `src/shared/fileGlob` | Collapses `***+` and `**/**`; `literalPattern`/`folderPattern` escape `,{}*?[ ` & edge spaces. |
| `CTR-11` | Drop name hygiene | `sanitizeDropName` | Strips control, illegal chars (`\/:*?"<>`, pipe), edge dots/spaces & `.ssl-studio-tmp`; fallback. |
| `CTR-12` | Backend file RPC | `BackendApi` + evt | `list`, `files`, `sizes`, `read`, `write`, `create`, `rename`, `copy`, `trash`, `nestedRepos`, reveal. |
| `CTR-13` | Tree a11y & CSS | ARIA tree + AA | `role="tree"`/`treeitem`, `aria-current`, SR cut text, square icon buttons, 27-theme AA contrast. |
| `CTR-14` | Public boundary | `AGENTS.md` | No work STARLIMS code, deployment hosts, staff names, opencode transcripts, or secrets in repo. |

**Contract details:**
- For `CTR-01` (`F-13`, Option A), `WorkspaceFiles.inside()` checks the requested path lexically against the root spelling the folder was opened with (`this.root`) before resolving symlinks against `realRoot`. A workspace opened through an alias (for example `/var/...` where the OS realpath is `/private/var/...`, or any symlinked ancestor) accepts paths under the alias, and in-root symlinks still resolve; the realpathed spelling of the same file is rejected as `outside the workspace`, and the reverse holds for a folder opened at its real path.
- For `CTR-04` and `ERR-05`, every queued mutation re-checks Read-Only (`assertWritable`), root protection (`holdsRoot`), and `!disposed && workspace === ws` again inside its `Serial` lock, so a folder made Read-Only, removed, or a workspace switched while a write waited is refused (C3-2). A closed `WorkspaceCollection` (switched away or disposed) refuses every mutation in `assertWritable` with `Workspace closed or changed.`, covering `create`, `rename`, `copy`, `writeImage`, `writeBytes`, and import writes queued behind a lock (C3-2b). `WorkspaceFiles.copy()` and `WorkspaceCollection.copy()` refuse workspace roots and nested-root ancestors as sources or targets (C3-1).

**Cross-cutting links:**
- Multi-root folder management, `.ssl-workspace` persistence, `WorkspaceCollection`, and fail-closed Read-Only locks: [Multi-Root Workspaces](multi-root-workspaces.md)
- Character encoding (`src/bun/encoding.ts`), unsaved hot-exit (`src/bun/unsaved.ts`), save conflict resolution, and `FileView`: [Code Editor, LSP & Formatting](code-editor-lsp-and-formatting.md)
- `Rows` roving-tabindex navigation, `RowMenu` / `Menu` clamping, `QuickPick`, and shell-wide `FilterBox` adoption: [Shell Chrome, Menus & Navigation](shell-chrome-menus-and-navigation.md)
- Shared IPC types (`Entry`, `FileText`, `BackendApi`): `src/shared/protocol.ts`
- Storage layers, XDG directories, and SQLite local history write hooks: `.agents/skills/ssl-studio-storage/SKILL.md`
- UI precedents, Solid 2.0.3 rules, Codicons, and 27-theme WCAG AA contrast: `.agents/skills/ssl-studio-ui-standards/SKILL.md`

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and failure/recovery paths (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | Empty dir / root | Clear empty hint | Ready for first `New file`, `New folder`, paste, or OS file drop without reload. |
| `STATE-02` | Loading / stale | `"Reading…"` hint | Stale async `backend.list` callbacks dropped on cleanup; bursts coalesce cleanly. |
| `STATE-03` | Unreadable folder | `not readable` row | Inline error row with `Enter` or toolbar `Refresh` retry once permissions are fixed. |
| `STATE-04` | Cut clip pending | Dimmed `.cut` row | Cleared on paste/trash/ws switch/root removal; kept if paste target exists; retargeted on move. |
| `STATE-05` | Scoped subfolder | Scope back bar | Retargets on rename/move; clears on trash, root removal, `All files`, or outside reveal. |
| `STATE-06` | Workspace switch | Clean tree reset | Prunes roots, clears Outline filter, aborts in-flight ops; recalls `tree:<wsKey>` once. |
| `STATE-07` | External disk edit | Sync or conflict | Clean tab reloads in place; binary tab bumps `kindVersion`; dirty tab flags conflict. |
| `STATE-08` | External delete | Keep open tab | Tells LSP `exists=false`, drops read-only non-tab caches; open tab stays so edits survive. |
| `STATE-09` | Trash w/ dirty tab | Keep dirty tab | Closes clean tabs, notifies dirty tab stays open (`save to put back`); `heldFromBefore` guards path. |
| `STATE-10` | Concurrent I/O | Serialized order | `Serial` + `heldAcrossPaths` + `linked` finish without mixed bytes, lost saves, or deadlock. |
| `ERR-01` | Path escape / loop | Reject `outside` | Blocks `..`, sibling prefix, outside/dangling symlinks & loops (`>40`) before disk access. |
| `ERR-02` | Invalid name | Said in the box | Not empty, `.`, control/NUL chars or `*.ssl-studio-tmp`; `..` only inside the open folder. |
| `ERR-03` | Target exists | Reject `already` | Blocks overwrite of file, dir, or dangling link; allows same-inode case-only rename only. |
| `ERR-04` | Self / descendant | Refuse move/copy | Blocks moving/copying dir into itself/descendant (incl. symlink) & moving to current parent. |
| `ERR-05` | Read-only target | Refuse write | Blocks OS read-only file (`W_OK`), unwritable dir (names file+dir, not tmp) & IDE RO folder. |
| `ERR-06` | Busy folder | Abort at `quietMs` | Fails after `10s` of nonstop saves (`"without a pause"`); leaves folder intact for retry. |
| `ERR-07` | Folder rename err | Fail in 1 turn | `moveFolder` does not sleep-retry on Win `EPERM` so late saves cannot recreate old folder. |
| `ERR-08` | Oversized file/img | Reject `>20 MiB` | `read` (`EFBIG`), `image`, `writeImage` (pre-decode), and OS drop fail fast w/ size limit. |
| `ERR-09` | Binary overwrite | Refuse text write | `write` blocks images & binaries (`!asText`); OS drop rejects non-image/non-`.docx` binaries. |
| `ERR-10` | Browser host trash | Guard & refuse | Omits menu trash in `!inApp`; `Delete`/cmd notifies desktop-only pre-modal; `web.ts` throws. |
| `ERR-11` | Missing/partial cp | No orphan files | Checks `source` before `mkdirSync`; cleans partial copy; failed untitled save leaves no 0-byte file. |
| `ERR-12` | Watcher error | Said, looked for | Drops stale callbacks after `close()`; an error is said once, and the window's focus looks again. |

---

## 5. Design Deltas

Append-only log of changes from the initial living spec.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-03` | Brownfield draft | — | Phase 1 oracle-guarded inventory from ADRs 0009, 0021, 0050 & code. |
| `2026-12-03` | Q1–Q7 & B1–B11 fixes | Draft tags | User confirmed Q1–Q7; split New file/folder, Reveal, browser trash guard & B1–B11. |
| `2026-12-03` | Pass 1 QA ratchets | D1–D5 bugs | Persist auto-open ws on create, same-root clip/root prune, .avif guard, EXDEV cleanup. |
| `2026-12-03` | Pass 2 QA ratchets | D6–D8 bugs | Isolate EXDEV copy cleanup from rmSync, clear seenMultiRoots in single-root, copy EEXIST. |
| `2026-12-04` | `.tab` data icon | `.csv`/`.tsv` | Add `.tab` to `fileIcon.ts` `"data"` endings per CSV & Tables Q2 confirmation. |
| `2026-12-06` | Cycle 2 QA ratchets | `C2-D1..7`, `P2-1` | Nested/scoped root menu, Primary idx>=1, Win path key, reset, Primary clip, async races & CI. |
| `2026-12-08` | Cycle 3 QA ratchets | `C3-1..C3-11` | Root copy, in-lock rechecks, peer-tab sync, `.git` guards, untitled save, reset & race guards. |
| `2026-12-08` | `F-12` Option B | Silent repo trash | Folder trash dialog names nested `.git` repos from a bounded scan; trash still allowed. |
| `2026-12-08` | `F-13` Option A | Implicit lexical | `CTR-01` documents strict lexical confinement to the opened root spelling. |
| `2026-12-12` | Pass 2 QA ratchets | `D1..D4` | Watcher events reach opener tab, closed ws refuses queued ops, unreadable scan, `.git` copy. |
| `2026-12-12` | Pass 3 QA ratchet | `D5` | `.git` guard also refuses in-workspace symlink aliases (realpath check). |
| `2026-12-13` | Pass 4 QA ratchets | `D6..D8` | Centralize `.git` refusal in `assertWritable`+locks across all mutators, APFS case & Win `.git.`. |
| `2026-12-13` | Pass 5 QA ratchets | `D9..D11` | Guard `saveWorkspaceAs`/settings `atomicWrite`, browser TOCTOU confinement, Unicode fold & Win ADS. |
| `2026-12-22` | New script command | Template by hand | A script starts from the house template, beside the open one, in one command. |
| `2026-12-23` | Windows' words | Raw errors | Recycle Bin, File Explorer; a file another program holds is named with the reason (0071). |
| `2026-12-23` | Two menu entries | — | Open in terminal on every row on disk; a menu on the rows of Open editors (0071). |
| `2026-12-23` | Win access kept | Plain rename | A save took away the access somebody had given to the file (ADR 0071). |
| `2026-12-24` | System clipboard | The app's own clip | Files are copied to and from the system's file manager (ADR 0021). |
| `2026-12-24` | Hard links on macOS | System's real path | macOS may name a file by its other name: a save then brought back a folder just moved. |
| `2026-12-25` | Cut, then renamed | Pasted as a copy | A cut of several files stays a cut when one is renamed or thrown away before the paste. |
| `2026-12-25` | Several rows | One row at a time | `Shift` and `Ctrl` choose several; cut, copy, paste, drag and trash take all (ADR 0084). |
| `2026-12-25` | File in front | Tree stayed shut | The tree opens to it, unless `explorerFollowsFile` is off (ADR 0084). |
| `2026-12-25` | New folder | Keyboard on button | The new folder has the keyboard, and what is made next goes into it. |
| `2026-12-25` | Open editors | Sign at wrong end | A folder that begins with `_` or `.` is shown as it is written. |
| `2026-12-25` | Keyboard comes in | On the first row | It lands on the file that is open. |
| `2026-12-25` | Every row | `Ctrl+A` did nothing | `Ctrl+A` chooses all that is shown (ADR 0084). |
| `2026-12-26` | Old name in calls | Nothing said | After a rename or a move, calls with the old name are found and shown (ADR 0093). |
| `2026-12-26` | Name box | Shut with an error | It stays open, says why, and keeps what was typed. A name may lead upwards in the project. |
| `2026-12-26` | Drag | To rows in sight | The list goes on at its edges, and a folder that is waited on opens. |
| `2026-12-26` | Size badge | On every file | It is for scripts: the house limit says nothing about a log or a price list. |
| `2026-12-26` | Save as… | Not there | A copy under another name, in a place that is browsed for (ADR 0092). |
| `2026-12-26` | Script put aside | `.bak` in the calls | Renamed to what is no code, or with its old name still taken, it offers only to show the calls. |
| `2026-12-26` | Way beside | Refused | A name may lead into another folder that is open. |
| `2026-12-26` | Move to folder… | Drag, cut, paste | In the menus and the command list. The folder is browsed for (ADR 0097). |
| `2026-12-26` | New file | Keyboard stayed | The new file has the keyboard (ADR 0098). |
| `2026-12-26` | Explorer's key | First row | It goes to the row of the open file (ADR 0098). |
| `2026-12-27` | Open editors | Open file not seen | The list goes to the file that is open. |
| `2026-12-27` | Order of names | `10` before `2` | One order for every list of files, scripts and procedures (`nameOrder.ts`), as one counts. |
| `2026-12-27` | Open editors, narrow | Folder over name | The folder gives way before a letter of the file’s name does. |
| `2026-12-27` | Saving on Windows | Told as a change | The file that Windows makes while another is replaced is not told of. |
| `2026-12-27` | Category renamed | Whole names only | Also says where a text ends behind the old name, `"Meters."`, and shows those places. |
| `2026-12-28` | Double click | Shut the tree | The second click is for the file of the first, though the tree went down meanwhile (`REQ-02`). |
| `2026-12-28` | No watch left | Changes not seen | It is said once, and looked for each time the window is come back to (`REQ-17`). |
| `2026-12-28` | Word file dropped | Losses not said | The notice says where its pictures went, and what of it did not come in (`REQ-09`). |
| `2026-12-28` | Replaced folder | F2 left callers out | The backend tells of it (`folderReplaced`), and the language server starts anew (`REQ-17`). |
| `2026-12-28` | New date on a folder | Taken for a new one | Only another folder, or the end of its watch, counts as a replacement (`REQ-17`). |
| `2026-12-28` | Folder away briefly | New scripts unknown | Where a file was looked for meanwhile, its return counts as a replacement (`REQ-17`). |
| `2026-12-28` | Script back on disk | Callers unknown | The language server hears of it as of a saved one, and reads it again (`REQ-17`). |
| `2026-12-28` | Closed script | Change told to none | Without a file watch the return to the window tells of each changed file (`REQ-17`). |
| `2026-12-28` | Why it comes late | Not in Output | The reason stands there from the first notice on, once for each folder (`REQ-17`, `ERR-12`). |
| `2026-12-28` | Git's own store | Said to show late | Nothing is said where only `.git` or a skipped folder has no watch (`REQ-17`). |
| `2026-12-29` | Stash dropped | Row stayed | The folder with the stashes is watched where git keeps it outside (`REQ-01`). |
| `2026-12-29` | Folder swapped | Old scripts kept | The language server forgets what was in it and reads what is there (`REQ-17`). |
| `2026-12-29` | Link in the way | Led out of project | Every link on the way is looked at, and git goes by it too (`REQ-17`). |
| `2026-12-29` | Link turned | Files refused | A link the folder was opened by is followed; one that has come since is not (`REQ-17`). |
| `2026-12-28` | Folder put anew | Not looked at | The return to the window tells of what is gone and what is there, tabs and symbols too (`REQ-17`). |

---

## 6. Verification & Traceability

Default-FAIL traceability matrix. Independent Cycle 3 `qa-evaluator` passes verified all
68 rows (`C3-1..C3-11`, `F-12` Option B, `F-13` Option A, and `D1..D11`) across deterministic
unit/contract/state-machine suites, live Bun security/TOCTOU probes, and headless Chromium.

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, live-ui` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (C3-10) |
| `REQ-02` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts`, `test/r8bPanelsAndMenus.test.ts` (tree keys & reveal) |
| `REQ-03` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (sizes, git marks, limits.bytes & 27-theme contrast) |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (B7/B9, C3-5, D7) |
| `REQ-05` | `PASS` | `unit, live-ui` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (C2-D6, C3-8) |
| `REQ-06` | `PASS` | `unit, live-ui` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (C3-4, F-12, D3, D5-D9) |
| `REQ-07` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts`, `test/explorerMoves.test.ts`, `test/fileClipboard.test.ts` |
| `REQ-08` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts`, `test/explorerMoves.test.ts` (drag/drop & B2) |
| `REQ-09` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (OS drop, Q4, .docx, UTF-16; C3-8 RO/removal) |
| `REQ-10` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (copyPath whole/rel/name/Win/clipboard error fallback) |
| `REQ-11` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (Open Editors Q7/B10, D3; C3-6 root expansion) |
| `REQ-12` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (browseFolderInExplorer & retargetScopedFolder B6/B7) |
| `REQ-13` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (showInExplorer sidebar/open/unscope/ancestor expand) |
| `REQ-14` | `PASS` | `unit` | `test/explorerFilesViewAssurance.test.ts` (accordion localStorage persistence & height clamps) |
| `REQ-15` | `PASS` | `pairwise, live-ui` | `test/explorerFilesViewAssurance.test.ts` (pairwise menu, Q2/Q3/Q6; C3-9 aborts) |
| `REQ-16` | `PASS` | `unit, contract` | `test/explorerFilesAssurance.test.ts`, `test/fileKind.test.ts` (binary/image detection & 20 MiB) |
| `REQ-17` | `PASS` | `unit, state-machine` | `test/unwatched.test.ts`, `test/explorerFilesAssurance.test.ts` (B5/B11; C3-3; C3-3b) |
| `REQ-18` | `PASS` | `unit, state-machine` | `test/explorerFilesViewAssurance.test.ts` (B11 fileChangedOnDisk burst debounce & live sync) |
| `REQ-19` | `PASS` | `unit, contract` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (Q3 system/reveal) |
| `REQ-20` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts`, `test/paths.test.ts`, `test/fileGlob.test.ts` |
| `REQ-21` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts`, `test/filtersAndMarks.test.ts` (C3-7) |
| `REQ-22` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts`, `test/fileIcon.test.ts` (SQL/.tab & Solid FileMark) |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/explorerFilesViewAssurance.test.ts` (8-row pairwise matrix & section persistence keys) |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/explorerFilesViewAssurance.test.ts` (8-row matrix, D1 create auto-open & Outline filter) |
| `KNOB-03` | `PASS` | `pairwise, live-ui` | `test/explorerFilesViewAssurance.test.ts` (clampExplorerHeight & resizeOpenEditorsHeight) |
| `KNOB-04` | `PASS` | `unit` | `test/explorerFilesViewAssurance.test.ts` (openFolders, selftest; C3-6 tree-roots memory) |
| `KNOB-05` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (DEFAULT_SETTINGS.limits.bytes near/over thresholds) |
| `KNOB-06` | `PASS` | `unit` | `test/explorerFilesViewAssurance.test.ts` (resolveDropAttachmentsDir custom/docs/default) |
| `KNOB-07` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (explorerChordAction, row keys & rowMoves tree nav) |
| `KNOB-08` | `PASS` | `unit, contract` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (B5/B11, F-12) |
| `KNOB-09` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (UNLISTED & B8) |
| `KNOB-10` | `PASS` | `contract` | `test/explorerFilesViewAssurance.test.ts` (DRAG_TYPE, effectAllowedFor & dragEffect pairs) |
| `CTR-01` | `PASS` | `contract, unit` | `test/explorerFilesAssurance.test.ts`, `test/r1aBackendSecurity.test.ts` (C3-11, F-13, D11) |
| `CTR-02` | `PASS` | `contract, unit` | `test/explorerFilesAssurance.test.ts`, `test/pass3LowsBackendFiles.test.ts` (C3-5) |
| `CTR-03` | `PASS` | `contract, unit` | `test/explorerFilesAssurance.test.ts`, `test/pass4LowsBackendFiles.test.ts` (symlink/hardlink) |
| `CTR-04` | `PASS` | `state-machine` | `test/explorerFilesAssurance.test.ts` (Serial FIFO; C3-2, C3-2b, D6, D9, D11 lock rechecks) |
| `CTR-05` | `PASS` | `contract, unit` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (C3-1, C3-4b, D5-D10) |
| `CTR-06` | `PASS` | `contract, unit` | `test/explorerFilesAssurance.test.ts` (B1 lstat-before-mkdir, no-overwrite & 90-step FS oracle) |
| `CTR-07` | `PASS` | `contract, unit` | `test/explorerFilesAssurance.test.ts`, `test/pass4LowsBackendFiles.test.ts` (image/binary RPC cap) |
| `CTR-08` | `PASS` | `contract, unit` | `test/explorerFilesAssurance.test.ts` (resolveDirs XDG priority & relative env ignore) |
| `CTR-09` | `PASS` | `contract, unit` | `test/explorerFilesAssurance.test.ts`, `test/paths.test.ts` (isAllowedContextPath guard) |
| `CTR-10` | `PASS` | `contract, unit` | `test/explorerFilesAssurance.test.ts`, `test/fileGlob.test.ts` (ReDoS-safe glob & escaping) |
| `CTR-11` | `PASS` | `contract, unit` | `test/explorerFilesViewAssurance.test.ts` (B8 sanitizeDropName control/illegal/tmp hygiene) |
| `CTR-12` | `PASS` | `contract` | `test/explorerFilesAssurance.test.ts` (BackendApi file RPCs; F-12 nestedRepos confinement) |
| `CTR-13` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (ARIA tree, Q7 aria-current, B4/B10 CSS, 27-theme AA) |
| `CTR-14` | `PASS` | `contract` | `test/explorerFilesAssurance.test.ts` (public-repo data boundary hygiene scan) |
| `STATE-01` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (useListing empty folder state) |
| `STATE-02` | `PASS` | `unit, state-machine` | `test/explorerFilesViewAssurance.test.ts` (useListing loading/stale/B11; C3-10) |
| `STATE-03` | `PASS` | `unit, live-ui` | `test/explorerFilesViewAssurance.test.ts` (useListing unreadable folder EACCES & retry recovery) |
| `STATE-04` | `PASS` | `state-machine` | `test/explorerFilesViewAssurance.test.ts` (120-step UI state-machine: clip clear/keep/retarget B2) |
| `STATE-05` | `PASS` | `state-machine` | `test/explorerFilesViewAssurance.test.ts` (120-step UI state-machine: scoped folder B6/B7) |
| `STATE-06` | `PASS` | `state-machine` | `test/explorerFilesViewAssurance.test.ts` (120-step machine B3; C3-6..C3-9 resets & aborts) |
| `STATE-07` | `PASS` | `unit, state-machine` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (C3-3, C3-3b) |
| `STATE-08` | `PASS` | `unit, state-machine` | `test/explorerFilesViewAssurance.test.ts` (external delete keeps open tab & drops non-tab cache) |
| `STATE-09` | `PASS` | `unit, state-machine` | `test/explorerFilesViewAssurance.test.ts` (fileRemoved dirty tab & heldFromBefore guard) |
| `STATE-10` | `PASS` | `state-machine` | `test/explorerFilesAssurance.test.ts` (Serial & 90-step FS machine; C3-2 lock-race RO) |
| `ERR-01` | `PASS` | `unit, contract` | `test/explorerFilesAssurance.test.ts` (escapes/links/loops; C3-11; F-13 foreign realpath) |
| `ERR-02` | `PASS` | `unit` | `test/explorerFilesViewAssurance.test.ts` (B8 nameProblem invalid/NUL/control/tmp rejection) |
| `ERR-03` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts` (target exists refusal & same-inode case-only rename) |
| `ERR-04` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (self/descendant) |
| `ERR-05` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (C3-2, C3-8) |
| `ERR-06` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts` (heldAcrossPaths quietMs timeout on busy folder) |
| `ERR-07` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts` (moveFolder fails in 1 turn without sleep-retry) |
| `ERR-08` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (>20 MiB caps) |
| `ERR-09` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (binary guard) |
| `ERR-10` | `PASS` | `unit, live-ui` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (Q2 web trash) |
| `ERR-11` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts`, `test/explorerFilesViewAssurance.test.ts` (B1, D5, C3-5) |
| `ERR-12` | `PASS` | `unit` | `test/explorerFilesAssurance.test.ts` (B5 post-close watcher guard & non-fatal error handling) |

---

## 7. Open Questions & Ambiguities

*(All Phase 1 questions Q1–Q7 resolved by user confirmation on 2026-12-03.)*

- None.
