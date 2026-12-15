# ADR 0057: opencode-Blended Customizations, Hybrid Runtime, and Scoped Plan Builds

**Status:** Accepted
**Date:** 2026-12-14
**Decided by:** the user, unifying SSL Studio's AI customizations and runtime
with `opencode` (`>=2.2.5 <2.6.0`) while preserving SSL Studio's safety and
text-as-truth guarantees.

Extends [ADR 0004](0004-opencode-through-its-service-api.md),
[ADR 0005](0005-a-plan-is-a-document-of-its-own.md),
[ADR 0013](0013-the-agent-is-told-the-work-a-question-is-for.md),
[ADR 0026](0026-schema-is-kept-by-kind-and-prompts-are-kept.md),
[ADR 0052](0052-workspace-sqlite-storage-and-local-history.md),
[ADR 0053](0053-settings-editor-and-agent-customizations.md), and
[ADR 0056](0056-multi-root-workspaces.md).

## Context

- SSL Studio previously stored new agents, skills, rules, and prompts under
  `.agents/` and `~/.config/ssl-studio/` while `opencode` read `.opencode/`
  and `~/.config/opencode/`. Customizations authored in SSL Studio were
  invisible to `opencode` CLI/TUI, and `opencode` files were invisible in the
  Customizations Hub.
- Chat truncated skills to 3,500 characters in prompt text while Tidy used
  `opencode`'s native `skills[]` API; Custom Agent `model`, `skills`, and
  permission metadata were parsed for display only; `applyTo` instruction
  rules were not matched against the active file; and `OPENCODE_CONFIG_CONTENT`
  wrote legacy `mcp.<id>` instead of `opencode` v2's strict `mcp.servers.<id>`.
- `opencode` moved to `v2.5.x`, outside the prior `<2.4.0` range.
- Planning Mode still routed single-step, stage, and targeted test updates
  through full-plan flows or manual drafts rather than scoped builds and
  recorded manual STARLIMS run notes.

## Decision

### 1. opencode-First Blended Storage and Discovery

- **Default write targets:** New customizations created in SSL Studio write
  to native `opencode` folders — `.opencode/` in Workspace scope and
  `~/.config/opencode/` in User scope — using plain Markdown with YAML
  frontmatter (ADR 0002):

| Kind | Workspace path | User path | Role |
| --- | --- | --- | --- |
| Skill | `.opencode/skills/` | `skills/*/SKILL.md` | Open-standard skill bundle with optional `references/` and `scripts/`. |
| Agent | `.opencode/agents/` | `agents/*.md` | Custom agent persona with mode, model hint, skills, and permissions. |
| Command | `.opencode/commands/` | `commands/*.md` | Reusable `/slash` prompt supporting `$ARGUMENTS`, `agent`, and `model`. |
| Rule | `.opencode/rules/` | `rules/*.md` | Always-on or `applyTo` glob-scoped coding and review instructions. |

- **Unified multi-source discovery:** `CustomizationsStore` discovers and
  edits `.opencode/`, `~/.config/opencode/`, `.agents/`, `.github/`,
  `docs/knowledge/prompts/`, `~/.config/ssl-studio/`, and `~/.agents/`, plus
  read-only visibility into `~/.claude/skills/` and `opencode.json` MCP server
  entries (without modifying arbitrary keys or secrets inside `opencode.json`).
- **Config overlay bridge:** Private `opencode` servers receive a strict
  `opencode` v2 `OPENCODE_CONFIG_CONTENT` overlay (`mcp.servers.<id>`, extra
  `skills[]` directories, always-on `instructions[]`, bridged `agents`, and
  bridged `commands`) while workspace MCP servers keep SHA-256 trust gating.
- **Promote and duplicate:** Users can duplicate any customization or copy it
  between Workspace and User scopes (including skill `references/` and
  `scripts/`), with full read-only and symlink-containment guards.

### 2. Hybrid opencode v2.5+ Runtime and Interactive Approvals

- **Version range and server modes:** Widen `OPENCODE_RANGE` to
  `>=2.2.5 <2.6.0`. Keep a private `opencode serve --stdio --port 0` server as
  the default, and add a User-only `agentUseBackgroundService` toggle to attach
  to the local background service (`~/.local/state/opencode/service.json`) at
  run time without persisting its password.
- **Live catalog and reload:** Expose `GET /api/agent`, `GET /api/skill`,
  `GET /api/command`, `GET /api/mcp`, and `POST /api/location/reload` through
  `AgentRuntime`. Saving or creating Markdown customizations reloads `opencode`
  in place without unnecessary restarts.
- **Hybrid execution profiles:** Normal chat, Tidy, and unattended Plan
  automation keep the strict `sandbox` deny ruleset (ADR 0004) and `ReviewView`
  edits (ADR 0002). Custom Agents may opt into `read-only` (workspace
  `read`/`glob`/`grep`/`skill`/`subagent`) or `interactive` (read tools plus
  `ask` on `edit`/`shell`/`webfetch`/`websearch`/`question`) profiles.
  Interactive chat renders inline `permission.asked` and `form.created`
  approval cards (`once` / `always` / `reject`; `shell` never offers `always`).
  Automation turns always remain strictly non-interactive.
- **Reasoning variants and thinking:** Expose per-model `variants` via
  User-only `agentReasoningVariant` and stream `session.reasoning.delta` into
  a collapsible disclosure in replies.
- **Deterministic context and slash UX:** Match `applyTo` instruction rules
  against the active file inside the 18,000-character context budget, auto-wire
  persona `skills` and local/confirmed `model` hints, pass native `agent` and
  `skills[]` IDs to `opencode` when loaded, and provide an inline `/` command
  picker with `$ARGUMENTS` substitution in the Agent composer.

### 3. Structured Customizations Studio

- Upgrade `CustomizationsView` with a `Structured | Raw Markdown` editor
  drawer backed 1:1 by the real Markdown file, live `opencode` sync badges,
  a skill bundle asset viewer (`references/`, `scripts/`), and runtime catalog
  visibility for built-in `opencode` agents and skills.

### 4. Scoped Planning Mode Builds and Manual Run Notes

- Support single-step and stage-level targeted builds when `<Name>.plan.md` is
  current (reusing the persisted run and `ReviewView` pipeline while preserving
  untouched procedures and prompting for paid cost caps with the scoped unit
  count), targeted `<Plan>Tests.ssl` updates for changed steps/tests, and
  optional `lastRun` manual STARLIMS verification records on `plan.tests` that
  flag stale runs automatically when linked steps drift.

## Consequences

- Authors work in one place: agents, skills, rules, and `/commands` created in
  SSL Studio work immediately in `opencode` CLI/TUI and vice versa.
- Existing `.agents/`, `.github/`, `docs/knowledge/prompts/`, and
  `~/.config/ssl-studio/` repositories continue working with zero migration
  breakage.
- All security boundaries (User-only billing and server settings, workspace
  MCP SHA-256 trust, symlink confinement, read-only folder locks, zero secret
  persistence, and non-interactive automation sandboxing) remain intact.
