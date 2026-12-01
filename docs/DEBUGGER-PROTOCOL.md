# SSL Studio Debugger Protocol

This document defines the public wire contract spoken by SSL Studio's debugger host (`src/bun/debug.ts`). Any conformant external runtime or STARLIMS Dev bridge can implement this contract without modifying SSL Studio.

## Supported Backends

| Backend | Transport | Capabilities |
| --- | --- | --- |
| `starlims-http` | HTTPS JSON | Live Dev run, Data Source results, SQL trace, trace-replay stepping |
| `dap-stdio` | DAP stdio | Full interactive breakpoints, stepping, scopes, watches, and eval |
| `local-sql` | Isolated SQLite | Offline SQL `.ds` and `.sql` execution against workspace fixtures |

## 1. Standard DAP over stdio (`dap-stdio`)

Adapters launched via User Settings (`debugAdapterCommand` + `debugAdapterArgs`) speak Microsoft Debug Adapter Protocol (DAP) framed over stdin/stdout using `Content-Length: <bytes>\r\n\r\n<json>`.

### Standard Requests Used

| Request | Purpose |
| --- | --- |
| `initialize` | Negotiate adapter capabilities (`clientID: "ssl-studio"`) |
| `launch` | Start a script, procedure, or `.ds` run with workspace root and inputs |
| `setBreakpoints` | Sync file breakpoints, conditions, and log messages |
| `configurationDone` | Signal initial breakpoints are synced and begin execution |
| `continue` | Resume execution until next breakpoint or termination |
| `next` | Step Over the current SSL statement |
| `stepIn` | Step Into a called procedure, method, or data source |
| `stepOut` | Step Out of the current frame |
| `stepBack` | Step backward when supported by the adapter or Trace Replay |
| `pause` | Request pause at the next safe statement boundary |
| `stackTrace` | Fetch current call stack frames (`source.path`, `line`, `name`) |
| `scopes` | Fetch frame scopes (Locals, Parameters, `Me`, Publics, Session) |
| `variables` | Expand structured values (arrays, objects, datasets) lazily |
| `evaluate` | Evaluate Watch expressions or Debug Console inputs in a frame |
| `disconnect` | Terminate the active session cleanly |

### Launch Arguments (`launch.arguments`)

```json
{
  "workspaceRoot": "/path/to/workspace",
  "targetKind": "script",
  "program": "/path/to/workspace/src/DueDates/PlanDueDate.ssl",
  "procedure": "ComputeDueDate",
  "source": null,
  "parameters": [
    { "name": "sSampleId", "type": "string", "value": "S-1001" }
  ],
  "fixtures": [
    "/path/to/workspace/schema/database/DEMO_SAMPLES.sql"
  ],
  "stopOnEntry": false,
  "rollback": true
}
```

### Public STARLIMS DAP Events (Optional Extensions)

Adapters may emit these custom DAP `event` messages in addition to standard `stopped`, `continued`, `output`, and `terminated` events:

| Event | Payload Summary |
| --- | --- |
| `ssl/dataSourceResult` | Tabular columns, rows, row count, elapsed ms, and return value |
| `ssl/sqlEvent` | Executed SQL text, bound parameters, elapsed ms, row count, error |
| `ssl/dbDiff` | Before/after table row counts with inserted and deleted rows |
| `ssl/traceReplay` | Captured trace frames with per-line variable snapshots for replay |

## 2. STARLIMS Dev Server Bridge (`starlims-http`)

See [STARLIMS-DEBUG-BRIDGE.md](STARLIMS-DEBUG-BRIDGE.md) for the complete HTTPS JSON contract, authentication modes, safety guardrails, and clean-room reference template.

## 3. Built-In Local SQL Data Source Runner (`local-sql`)

For SQL-mode `.ds` files (ADR 0038) and `.sql` files, SSL Studio runs queries inside an ephemeral in-memory `bun:sqlite` database:

1. Loads selected DDL and seed SQL files from the workspace (validated inside workspace root).
2. Snapshots initial table rows before execution.
3. Strips leading SQL data-source directives (such as `:NULLASBLANK := true;`, `:INVARIANTDATECOLUMNS`, and `:PARAMETERS`) via `localSqlRunner.ts` (and supports optional `sqlStartLine` boundaries from `sqlDataSource.ts`) while blocking `ATTACH`, `DETACH`, `VACUUM`, `EXPLAIN` variants, and unsafe `PRAGMA` statements.
4. Converts STARLIMS `?paramName?` placeholders into safe positional SQLite bindings (`?`), preventing SQL injection and preserving types.
5. Returns columns, rows (converting `NULL` to `""` when `:NULLASBLANK` is enabled while flagging original nulls for display), SQL query timing, and a table-by-table DB diff.
