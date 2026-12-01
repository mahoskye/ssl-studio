# STARLIMS Dev Server Debug Bridge

This guide defines the clean-room HTTPS bridge contract for connecting SSL Studio's primary `starlims-http` debugger backend to a **non-production STARLIMS Dev/Test server**.

> [!CAUTION]
> **Never deploy a debug bridge to Production.** Always gate bridge endpoints behind an explicit non-production environment flag and require authenticated Dev accounts. SSL Studio rejects workspace-configured server URLs (User settings only, ADR 0053) and asks for explicit confirmation before executing against a remote server.

## Endpoint Contract

Configure `debugServerUrl` in **User Settings** (for example `https://dev-lims.internal/ssl-bridge` or `http://127.0.0.1:8787` when running through a local authenticated proxy).

| Route | Method | Purpose |
| --- | --- | --- |
| `/health` | `GET` | Return bridge version, STARLIMS env name, and supported modes |
| `/run-script` | `POST` | Execute a server script procedure with typed parameters |
| `/run-datasource` | `POST` | Execute an SSL or SQL data source and return tabular rows |
| `/trace-script` | `POST` | Execute with trace capture and return frames for replay stepping |

### Authentication Modes (`debugServerAuthMode`)

| Mode | Header / Flow |
| --- | --- |
| `none` | Local loopback proxy handling IIS/NTLM/SSO outside SSL Studio |
| `bearer` | `Authorization: Bearer <token>` prompted at runtime only |
| `basic` | `Authorization: Basic <base64>` prompted at runtime only |
| `header` | Custom `X-SSL-Studio-Token` header prompted at runtime only |

Credentials are kept in memory for the current IDE session only — never written to `.ssl-studio/`, `settings.json`, `localStorage`, or SQLite.

### `GET /health` Response

```json
{
  "ok": true,
  "bridgeVersion": "1.0",
  "environment": "DEV",
  "production": false,
  "capabilities": {
    "runScript": true,
    "runDataSource": true,
    "traceReplay": true,
    "rollback": true
  }
}
```

If `"production": false` and `"ok": true` are not both explicitly returned (or if `environment` indicates Production), SSL Studio **refuses** to run or debug against the endpoint.

### `POST /run-script` & `POST /trace-script` Request

```json
{
  "scriptName": "DueDates.PlanDueDate",
  "procedure": "ComputeDueDate",
  "source": null,
  "parameters": [
    { "name": "sSampleId", "type": "string", "value": "S-1001" }
  ],
  "breakpoints": [14, 28],
  "rollback": true,
  "timeoutMs": 30000
}
```

- `scriptName` uses STARLIMS dotted naming (`Category.ScriptName`).
- `source` is optional unsaved draft text (bridges may ignore or reject draft source for security and execute only checked-in Dev scripts).
- `rollback: true` instructs the bridge to wrap database writes in a transaction and roll back after capturing results.

### `POST /run-datasource` Request

```json
{
  "dataSourceName": "DueDates.SamplesDueSoon",
  "source": null,
  "parameters": [
    { "name": "dCutoff", "type": "string", "value": "2026-12-01" }
  ],
  "rollback": true,
  "maxRows": 500,
  "timeoutMs": 60000
}
```

### Shared Execution Response Shape

```json
{
  "ok": true,
  "elapsedMs": 42,
  "returnValue": 3,
  "output": [
    { "category": "stdout", "text": "Computed 3 working days" }
  ],
  "dataSourceResult": {
    "columns": ["SAMPLEID", "DUEDATE", "STATUS"],
    "rows": [["S-1001", "2026-12-03", "IN_PROGRESS"]],
    "nullCells": [[false, false, false]],
    "nullAsBlank": false,
    "rowCount": 1,
    "truncated": false
  },
  "sqlEvents": [
    {
      "sql": "SELECT SAMPLEID, DUEDATE, STATUS FROM SAMPLES WHERE DUEDATE <= ?dCutoff?",
      "params": { "dCutoff": "2026-12-01" },
      "elapsedMs": 11,
      "rowCount": 1
    }
  ],
  "dbDiff": {
    "changed": false,
    "tables": []
  },
  "traceFrames": [
    {
      "step": 1,
      "script": "DueDates.PlanDueDate",
      "path": "src/DueDates/PlanDueDate.ssl",
      "procedure": "ComputeDueDate",
      "line": 14,
      "locals": { "sSampleId": "S-1001", "nDays": 3 },
      "me": {},
      "publics": {},
      "session": {}
    }
  ],
  "error": null
}
```

When `traceFrames` is present, SSL Studio enters **Trace Replay** mode so you can step forward, step backward, inspect variables at each captured line, and jump directly to matching lines in the editor.

## Clean-Room Starter Bridge Pattern

A STARLIMS team can expose these routes in one of two ways:

1. **STARLIMS REST / Server Script Endpoint (Dev only):** Add a Dev-only server script wired to a STARLIMS REST service that checks a non-production flag, invokes `ExecFunction(sTarget, aArgs)` or `RunDS(sDsName, aArgs, "DATASET")` inside a rollback-capable block, catches runtime errors with `:TRY`/`:CATCH`, and serializes the JSON payload above.
2. **Local Authenticated Proxy (recommended for IIS / Windows Auth):** Run a small local loopback helper (`http://127.0.0.1:8787`) that authenticates to your Dev STARLIMS REST/SOAP endpoint with your Windows/SSO session and translates responses into the JSON schema above. Point SSL Studio's `debugServerUrl` at `http://127.0.0.1:8787` with `debugServerAuthMode: "none"`.

```ssl
/* Dev-only clean-room skeleton for a STARLIMS bridge endpoint.
   Guard strictly with a non-production server setting before enabling. */;
:PROCEDURE DispatchDebugRequest;
:PARAMETERS sMode, sTarget, aArgs;
:DECLARE oResult;
	:IF !IsDevDebugBridgeEnabled();
		RaiseError("Debug bridge is disabled in this environment.");
	:ENDIF;
	:TRY;
		:IF sMode == "datasource";
			oResult := RunDS(sTarget, aArgs);
		:ELSE;
			oResult := ExecFunction(sTarget, aArgs);
		:ENDIF;
		:RETURN { .T., oResult, "" };
	:CATCH;
		:RETURN { .F., NIL, GetLastSSLError():Description };
	:ENDTRY;
:ENDPROC;
```
