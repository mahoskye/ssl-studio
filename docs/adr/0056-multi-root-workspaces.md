# ADR 0056: Multi-root workspaces, read-only folders, and primary root

**Status:** Accepted; what it says on Git pull and checkout in a read-only folder is superseded by [ADR 0117](0117-a-locked-folder-takes-in-what-others-have-made.md)  
**Date:** 2026-12-01  
**Decided by:** the user (extending [ADR 0002](0002-text-is-the-source-of-truth.md), [ADR 0003](0003-the-language-server-owns-ssl.md), [ADR 0009](0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0032](0032-design-precedents-and-interaction-standards.md), [ADR 0052](0052-workspace-sqlite-storage-and-local-history.md), and [ADR 0053](0053-settings-editor-and-agent-customizations.md)).

## Context

- STARLIMS developers frequently work on an active project or ticket repository while referencing one or more shared libraries, baseline/OOB script exports, or legacy modules in separate folders.
- Opening only one folder at a time forces developers to lose cross-folder Go-to-Definition, Find References, Call Graph navigation, Search, Quick Open, and Agent context attachment across reference codebases.
- Reference and baseline codebases must be protected from accidental edits, formatting, Replace All, cross-file symbol renames, Git mutations, or AI agent edits.
- Project-level governance artifacts (`.ssl-studio/project.toml`, Tickets, Specs, Plans, Schema docs, Registries, and catalogs) need a clear single owner even when multiple folders are open together.

## Decision

SSL Studio implements **VS Code-style multi-root workspaces** with per-folder **Read-Only** locking, explicit **Primary** folder designation, and desktop **New Window** support.

### Workspace file format (`.ssl-workspace` & `.code-workspace`)

- Saved multi-root workspaces use JSONC files with the `.ssl-workspace` extension, structured as a strict superset of VS Code's `.code-workspace` format (`folders` array plus optional `settings` object).
- SSL Studio opens both `.ssl-workspace` and `.code-workspace` files, preserves unrecognized VS Code fields on round-trip, and resolves relative folder paths against the workspace file's directory.
- Optional per-folder boolean flags `primary` (at most one active; defaults to the first folder) and `readOnly` (defaults to `false`) persist inside `folders[]`.
- Workspace-file `settings` obey the same User-only security boundary as `.ssl-studio/settings.json` (ADR 0053): executable paths, server URLs, and bridge settings (`USER_ONLY_SETTINGS`) are stripped when loaded from any workspace or folder file.

### Primary folder vs multi-root scope

| Surface | Scope | Rule |
| --- | --- | --- |
| Explorer & Search | All folders | Collapsible roots; Replace skips read-only folders |
| LSP & Call Graph | All folders | `initialize.workspaceFolders`; restart on folder edit |
| Git & History | Per folder | Independent repos and `<rootKey>.sqlite` snapshots |
| Docs & `project.toml` | Primary only | Tickets, specs, plans, schema, catalogs live in Primary |
| Settings | 3 tiers | User, then Primary/Workspace, then Folder overrides |
| Debug & Agent | Workspace-wide | Breakpoints and read context span all open roots |

### Fail-closed read-only enforcement

- Any workspace folder — including the **Primary** folder — may be marked `readOnly: true`.
- Backend enforcement resolves real paths (`resolveRealPath`) against **all** open roots using longest-root matching and fails closed whenever a target resolves inside any read-only folder (blocking nested-root and symlink bypasses).
- Every mutating surface respects `readOnly`: file save/write/create/rename/trash/copy-into, Search Replace, LSP cross-file rename and format, Git init/stage/unstage/commit/discard/checkout/stash-mutate, Docs/project setup/catalog writes, Settings/Customizations writes, History restore/clear, and Agent proposed edit acceptance.
- Copying **out** of a read-only folder into a writable folder, inspecting Git diffs/history, setting breakpoints, searching, and attaching files as Agent context remain fully available.

### Desktop multi-window support

- In the Electrobun desktop app, `File → New Window` spawns an independent window and backend session; `before-quit` verifies unsaved changes across every open window before quitting.
- In the browser host, `New Window` opens a new browser tab cleanly.

## Consequences

- `src/shared/workspaceFile.ts` defines the pure JSONC workspace file schema and path-routing helpers shared by Bun and view code.
- `src/bun/workspaceCollection.ts` coordinates multi-root `WorkspaceFiles`, shared write suppression, deduplicated file walking/watching, and fail-closed read-only checks.
- Adding or removing secondary folders updates `state.workspace` in place without discarding open tabs, terminals, Agent threads, or Debug sessions, restarting `starlims-lsp` with the updated `workspaceFolders` list.
