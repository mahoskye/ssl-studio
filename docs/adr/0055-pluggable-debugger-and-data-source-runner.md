# ADR 0055: Pluggable debugger and data source runner

**Status:** Accepted; where a local run takes its tables from is extended by [ADR 0113](0113-a-local-run-takes-its-tables-from-the-schema-folder.md)  
**Date:** 2026-11-29  
**Decided by:** the user (extending [ADR 0003](0003-the-language-server-owns-ssl.md), [ADR 0032](0032-design-precedents-and-interaction-standards.md), [ADR 0034](0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0038](0038-an-sql-data-source-is-shown-and-formatted-as-sql.md), [ADR 0052](0052-workspace-sqlite-storage-and-local-history.md), and [ADR 0053](0053-settings-editor-and-agent-customizations.md)).

## Context

- SSL Studio is a public IDE that edits STARLIMS scripts (`.ssl`, `.srvscr`) and data sources (`.ds`, `.sql`) without parsing or interpreting SSL itself (ADR 0003).
- Developers still need a fast way to run and debug scripts and data sources: setting breakpoints, inspecting variables and call stacks, passing parameters, viewing tabular data-source results, tracing SQL queries, and checking database mutations.
- No private or restricted conformance runtime may ever be shipped with or referenced by SSL Studio (`AGENTS.md`, `DATA-BOUNDARIES.md`).
- Developers may have access to a non-production STARLIMS server (primary target), may work offline against workspace SQL fixtures (`.ds` SQL mode + `schema/database/*.sql`), or may pair SSL Studio with a future clean-room public Debug Adapter Protocol (DAP) runtime.

## Decision

SSL Studio implements a **pluggable Debugger and Data Source Runner** built around three backends behind one shared UI and protocol (`docs/DEBUGGER-PROTOCOL.md`):

| Backend | Transport | Role |
| --- | --- | --- |
| `starlims-http` | HTTPS JSON | Primary live STARLIMS Dev bridge for scripts and data sources |
| `local-sql` | Isolated SQLite | Built-in offline runner for SQL data sources against workspace fixtures |
| `dap-stdio` | DAP stdio | Pluggable offline DAP adapter for local interactive SSL stepping |

### Clean-room and language boundaries

- SSL Studio stays free of any SSL parser or evaluator (ADR 0003). Procedure names, `:PARAMETERS`, and workspace symbols come from `starlims-lsp`.
- SQL-mode data sources (`.ds`, ADR 0038) and `.sql` files may execute locally in ephemeral in-memory `bun:sqlite` seeded from workspace `schema/database/*.sql` fixtures (ADR 0015), binding STARLIMS `?param?` placeholders safely as SQLite query parameters.
- Any external SSL execution runs in a user-configured remote STARLIMS Dev bridge or external DAP adapter. Automated tests run against public fake adapters (`test/fake-dap-adapter.ts` and an in-process HTTP bridge double in `test/debugBackend.test.ts`).

### Stepping and trace replay

- Interactive DAP adapters support live pause, breakpoints, conditional breakpoints, logpoints, Step Over, Step Into, Step Out, Continue, Call Stack, Scopes/Variables, Watch expressions, and Debug Console evaluation.
- Remote STARLIMS Dev servers cannot safely hold IIS worker threads paused indefinitely. The `starlims-http` bridge therefore also supports **trace replay**: executing a script or data source on Dev and returning captured per-line frames, variable snapshots, SQL queries, and results so the developer can step forward and backward through the run in the same Debugger UI.

### Security and storage

- All debug connection and executable settings (`debugServerUrl`, `debugServerAuthMode`, `debugAdapterCommand`, `debugAdapterArgs`, `debugDefaultBackend`) are **User-only** (`USER_ONLY_SETTINGS` and `USER_ONLY_SETTING_KEYS`, ADR 0053). Workspace files may never specify executables or remote URLs.
- Remote `debugServerUrl` requires `https:` (loopback `http://127.0.0.1` / `localhost` / `[::1]` allowed for local bridges and tests), rejects userinfo/query/fragment, and disables HTTP redirects (`redirect: "error"`).
- Credentials are never stored in workspace files, `localStorage`, or SQLite. Live bridge execution requires explicit non-production confirmation and defaults to transaction rollback where supported.
- Breakpoints, watch expressions, and recent non-secret parameter drafts persist per-workspace in `bun:sqlite` under `~/.local/share/ssl-studio/` (ADR 0052), leaving source files untouched (ADR 0002).

### UI precedent and context-aware shortcuts

- Debugger chrome follows **VS Code** (ADR 0032): Monaco gutter breakpoints, Run & Debug left sidebar, floating/header stepping toolbar, and bottom Debug panel (`Console` | `Result Grid` | `SQL Trace` | `DB Diff`).
- Keybindings stay **context-aware** (ADR 0034): during normal text editing, Sublime Text shortcuts (`F5`/`F9` Sort Lines, `F10` Menu Bar, `Ctrl+Shift+D` Docs/Duplicate) remain intact. While a debug session is active, `F5` (Continue), `F10` (Step Over), `F11` (Step Into), `Shift+F11` (Step Out), and `Shift+F5` (Stop) take precedence. `Ctrl+F9` (rebindable) and gutter clicks toggle breakpoints.

## Consequences

- `docs/DEBUGGER-PROTOCOL.md` defines the public DAP + STARLIMS extension contract.
- `docs/STARLIMS-DEBUG-BRIDGE.md` documents the Dev-only STARLIMS HTTP bridge contract and clean-room starter template.
- `docs/VISION.md` and ADR 0032 record the new Debugger surface and its User-only opt-in connectivity boundary.
