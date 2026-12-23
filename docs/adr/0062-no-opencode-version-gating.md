# ADR 0062: Do not gate opencode on a version range

**Status:** Accepted
**Date:** 2026-12-22
**Decided by:** the user: do not gate `opencode` behind a strict compatibility
range or maintain a version ceiling; support it regardless of version.
**Supersedes in part:** [ADR 0004](0004-opencode-through-its-service-api.md)
(refusing opencode versions outside a stated range) and
[ADR 0057](0057-opencode-blended-customizations-and-hybrid-agent-runtime.md)
(widening `OPENCODE_RANGE` to `>=2.2.5 <2.6.0`).

## Context

- ADR 0004 introduced `OPENCODE_RANGE` so the IDE would refuse an unfamiliar
  `opencode` version at connect time rather than failing mid-turn.
- In practice, `opencode` moves faster than SSL Studio's release cadence
  (`2.2.5` → `2.3.x` → `2.5.x` → `2.6.7`) while keeping the same HTTP service
  API (`/api/info`, `/api/model`, `/api/session`, `/api/event`).
- Every minor bump locked out developers with a `"opencode X.Y.Z cannot be
  used"` / `"outside the supported range"` refusal even when the server worked
  cleanly.

## Decision

- Remove `OPENCODE_RANGE` and all version-range checks from `findOpencode()`
  (`src/bun/tools.ts`) and `Agent.start()` (`src/bun/agent.ts`).
- `findOpencode()` checks only that the configured server URL is valid or that
  `opencode --version` runs cleanly (parsing a version string when present for
  display in the StatusBar and Agent panel).
- `Agent.start()` verifies connectivity and authentication against live
  `GET /api/info` and `GET /api/event` SSE, accepting any reported version (or
  none for custom/dev builds).
- Wait for staged model provider loading (`models()`) and subscribe to
  `model.updated` / `provider.updated` SSE events so custom and self-hosted
  providers that load after built-in cloud providers appear automatically.

## Consequences

- Upgrading `opencode` (including minor/major releases and pre-release/dev
  builds) works immediately without waiting for a compatibility-list bump in
  SSL Studio.
- If a future `opencode` release changes an HTTP endpoint or payload shape,
  the failure surfaces from the actual API call rather than a pre-emptive
  version gate, and the fix stays inside the single `Agent` adapter module
  (ADR 0004).
- `starlims-lsp` stays pinned (`LSP_PIN`, ADR 0003 & ADR 0060) because SSL
  Studio bundles and tests against its exact diagnostics, AST, and call-graph
  protocol.
