# ADR 0058: SSL Starter Pack, Profile-Aware Prompts, and LSP Feedback Loop

**Status:** Accepted
**Date:** 2026-12-14
**Decided by:** the user, making SSL Studio's prompts, skills, personas, slash
commands, and diagnostic feedback loop effective out of the box for STARLIMS
12 SSL development.

Extends [ADR 0002](0002-text-is-the-source-of-truth.md),
[ADR 0003](0003-the-language-server-owns-ssl.md),
[ADR 0004](0004-opencode-through-its-service-api.md),
[ADR 0032](0032-design-precedents-and-interaction-standards.md),
[ADR 0053](0053-settings-editor-and-agent-customizations.md), and
[ADR 0057](0057-opencode-blended-customizations-and-hybrid-agent-runtime.md).

## Context

- After ADR 0057 unified SSL Studio's Customizations Hub with `opencode`'s
  native `.opencode/` and `~/.config/opencode/` folders, three practical gaps
  remained for daily STARLIMS SSL work:
  1. **Out-of-the-box readiness:** Fresh installations lacked STARLIMS SSL
     skills, personas, slash commands, and `applyTo` rules, causing Planning
     Mode's `Build` (`ssl-new-procedure`), `Write tests` (`ssl-unit-test`),
     and `Tidy` (`ssl-tidy-*`) to fail until external files were manually
     copied.
  2. **Prompt/environment contradictions:** `composeQuestion()` told every
     interactive chat turn `"You cannot read files in this session"`, even
     when the selected persona ran under ADR 0057's `read-only` or
     `interactive` permission profile. Meanwhile, CLI-oriented skills
     instructed models to write files directly, conflicting with SSL Studio's
     `ReviewView` diff workflow.
  3. **Disconnected LSP feedback loop:** Interactive chat and Tidy prompts did
     not include live `starlims-lsp` diagnostics for the active SSL script,
     Agent diff proposals on SSL files were not validated via `starlims-lsp`
     before Accept, and `ReviewView` had no one-click repair handoff back to
     the Agent composer when checks failed.

## Decision

### 1. Curated Public-Safe SSL Studio Starter Pack

SSL Studio bundles a public-safe Starter Pack (`src/shared/sslStarterPack.ts`)
aligned with canonical STARLIMS 12 style-guide rules (without coupling to or
editing any sibling repository, and with zero hardcoded local paths or private
data):

| Kind | Count | Target folder | Contents |
| --- | --- | --- | --- |
| Skill | `12` | `skills/*/SKILL.md` | Authoring, class, DS, unit test, review, refactor, and 6 `ssl-tidy-*` skills. |
| Agent | `5` | `agents/*.md` | `ssl-author`, `ssl-reviewer`, `ssl-architect`, `ssl-debugger`, `ssl-maintainer`. |
| Command | `8` | `commands/*.md` | `/ssl-review`, `/ssl-fix-diagnostics`, `/ssl-new-proc`, `/ssl-write-tests`, etc. |
| Rule | `3` | `rules/*.md` | STARLIMS 12 essentials, SQL safety (`applyTo` SSL/SQL), and ReviewView format. |

- **Dual-mode authoring:** Every starter skill supports both SSL Studio's
  `sandbox` + `ReviewView` text-reply workflow and tool-enabled `read-only` /
  `interactive` / CLI sessions without contradicting itself.
- **LSP-verified examples:** Every ` ```ssl ` code block shipped in the
  Starter Pack is validated in automated tests against the pinned
  `starlims-lsp` binary (`--validate --strict --hungarian-types`, plus `--ds`
  for data-source examples) with zero errors.
- **Safe one-click installation:** `CustomizationsStore.installStarterPack()`
  installs into User (`~/.config/opencode/`) or Workspace (`.opencode/`) via a
  QuickPick menu in Customizations Studio (ADR 0032). It preflights every
  target path for confinement and writability before writing, skips existing
  files by default (`overwrite: false`) so user edits are never clobbered, and
  confirms with `danger` before an explicit overwrite/update.
- **Graceful built-in fallback:** When `ssl-new-procedure`, `ssl-unit-test`,
  or `ssl-tidy-*` is loaded in `opencode`, Planning Mode and Tidy pass it
  natively via `skills[]`. When not yet installed in `opencode`, SSL Studio
  injects its compact built-in starter guidance into the prompt (with a quiet
  hint to install the Starter Pack) instead of hard-failing.

### 2. Optional `ssl-mcp-server` User Setup Helper

- Customizations Studio's MCP Servers tab provides a one-click
  `Connect ssl-mcp-server…` helper that lets the user choose a local
  `ssl-mcp-server` folder (or `ssl-style-guide` checkout), validates a real
  `dist/index.js` (`node`) or `src/index.ts` (`bun run`) entrypoint, and
  writes `ssl-reference` to **User scope only** (`~/.config/ssl-studio/mcp.json`,
  `allowTools: true`). No machine-local paths are ever hardcoded or written
  into workspace files.

### 3. Profile-Aware Prompts, Live LSP Context, and Review Repair Loop

- **Profile-aware framing (`composeQuestion`):** Preserves the exact default
  `"sandbox"` framing when no profile is specified, and adapts framing for
  `"read-only"` (workspace read/search allowed; return fenced code or
  single-file unified diff for `ReviewView`) and `"interactive"` (approval
  cards gate file edits and shell commands; prefer minimal edits).
- **Live LSP diagnostics chip:** The Agent panel surfaces a toggleable
  `Diagnostics (N)` context chip whenever the active editor has `starlims-lsp`
  errors or warnings (`severity <= 2`), hash-tracked inside the `18,000`-char
  budget with actionable rule-code fix hints (`diagnosticFixHint()`).
- **LSP validation on Agent proposals & "Fix with Agent":**
  `reviewProposedEdit()` runs `session.analyze()` on proposed SSL text so
  `ReviewView` displays live `No SSL errors` checks. Whenever an actionable
  `ReviewView` has a failed check (`ok === false`) and supplies
  `onFixWithAgent`, a `Fix with Agent` button pre-fills the Agent composer
  with the failed checks, diagnostic hints, and proposed code — never
  auto-sending or auto-spending tokens (`AGENTS.md`).
- **Upgraded Tidy & Planning prompts:** Tidy injects baseline `starlims-lsp`
  diagnostics and `SSL_ESSENTIALS_GUARDRAIL`; Planning Mode injects
  `SSL_ESSENTIALS_GUARDRAIL` into unit and test prompts and enriches retry
  diagnostics with `diagnosticFixHint()`.

## Consequences

- Fresh SSL Studio workspaces can run Build, Write Tests, Tidy, and
  STARLIMS-aware chat immediately, and users can materialize editable files in
  `~/.config/opencode/` or `.opencode/` in one click.
- All SSL syntax, diagnostics, and formatting remain owned exclusively by
  `starlims-lsp` (ADR 0003); Starter Pack prompts and hints never parse SSL.
- Zero secrets, private paths, or paid-provider test calls enter the public
  repository.
