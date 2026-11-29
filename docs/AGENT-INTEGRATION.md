# Agent integration (running document)

**Status:** Living design and tracking document (started 2026-11-21; updated 2026-11-29).
**Scope:** How agents integrate across SSL Studio's flowchart, Assistant tab, code generation, review, and test workflows.

Targeted single-step and stage-level autonomous builds are staged behind the Agent composer handoff until execution policy settles. Whole-plan builds (`startBuild`) and test-script generation (`writeTests`) run when an approved companion `.plan.md` or accepted build is ready, while every other trigger hands a scoped implementation brief into the Agent panel with the ticket, `.plan.json`, `.plan.md`, and target `.ssl` files pre-attached — never spending tokens automatically (per `AGENTS.md`).

## Code status indicator

Every step and decision on the flowchart carries a five-state code indicator combining stoplight colours with grey and blue. State never relies on colour alone: each node also carries accessible status text, tooltip details, a legend entry, and a named status badge in the Selected step inspector (ADR 0007, ADR 0010).

| Colour | State | Meaning |
| --- | --- | --- |
| Grey | Not built | Newly added step or decision with no linked code yet. |
| Blue | Building | Agent build, refinement, or pending review is active or queued for this step. |
| Green | Built | Linked code exists, matches the chart, and has no warnings or errors. |
| Yellow | Needs rebuild | Step changed since the last build, has drift warnings, or has chart warnings. |
| Red | Needs attention | Implementing procedure is missing, build is stuck, or node has a blocking error. |

### Indicator rules

- **New nodes start Grey:** Adding a step or decision to an already-built chart marks it Grey (`Not built`), not Yellow (`Changed`), so analysts can immediately distinguish new unbuilt work from edits to existing built steps.
- **Built and clean is Green:** Steps and decisions linked to a built procedure with no drift or local edits show Green.
- **Edits and drift turn Yellow:** Changing a built step's text, notes, kind, or outgoing paths turns its dot Yellow until rebuilt. Chart-to-code drift warnings also surface as Yellow.
- **Missing code or stuck builds turn Red:** If an implementing procedure is deleted or renamed away (`gone`), a build unit gets stuck, or a blocking finding lands on the node, its dot turns Red.
- **In-flight agent work is Blue:** Active or queued build units and agent-suggested pending nodes show Blue.

## Build trigger entry points

Users think about building from different places depending on whether they are scanning the whole flow, triaging health findings, or editing a single step. Every trigger opens either the live build pipeline (when an approved `.plan.md` exists) or a pre-grounded Agent composer draft with ticket, plan, spec, and target scripts attached.

| Surface | Trigger | Scope | Behaviour |
| --- | --- | --- | --- |
| Assistant tab | Primary button | Whole plan / delta | Runs build if `.plan.md` is current; opens review if scripts wait; else drafts in Agent |
| Node right-click | Build / rebuild | Single step | Opens Agent draft with step context, ticket, plan, and target `.ssl` scripts attached |
| Stage right-click | Build stage | Steps in stage | Opens Agent draft scoped to stage ID with plan, spec, and target scripts attached |
| Canvas right-click | Build plan | Whole plan | Runs build when `.plan.md` is current; otherwise opens grounded Agent draft |
| Clean indicator | Status pill menu | Whole plan / check | Runs drift check, starts build, or opens grounded Agent draft |
| Chart `•••` menu | Build plan | Whole plan | Runs build when `.plan.md` is current; otherwise opens grounded Agent draft |
| Selected step | Step action btn | Single step | Opens drift fix draft when code drifted, or step implementation/rebuild draft in Agent |
| Plan inspector | Build plan btn | Whole plan | Runs build when `.plan.md` is current; otherwise opens grounded Agent draft |

### Trigger and handoff behaviour (current)

- Clicking a whole-plan build trigger starts `startBuild` when the companion `.plan.md` matches the current plan hash; otherwise it opens the **Agent** panel with a scoped brief and pre-attached context (`.plan.json`, `.plan.md`, target `.ssl` scripts, ticket, and `+ Governing docs`).
- Clicking a single-step, stage, drift, or pre-build test trigger opens the **Agent** panel with a scoped draft and the same auto-attached files — never sending a prompt or spending tokens until you press **Send**.
- Existing planning-mode actions (`Refine`, `Write plan doc`, `Build`, `Rebuild what changed`, `Write the test script`) run over the isolated `"automation"` channel so background automation never pollutes the interactive chat transcript.

## Architecture foundation (prepared)

Before adding further autonomous agent integrations, the agent subsystem was hardened across four layers:

- **Security & trust boundaries:** Symlink-safe customization containment, `0o600` user config writes, sanitized child process environment, remote HTTPS auth enforcement, explicit `trusted && !disabled && allowTools === true` MCP tool gating, and paid-model confirmation across both Agent panel and Settings.
- **Pluggable runtime seam:** `src/bun/agentRuntime.ts` defines `AgentRuntime` and structured `AgentReplyPart` (`text`, `reasoning`, `tool-call`), implemented by `src/bun/agent.ts` (`opencode`) so future runtimes can plug in without changing view or store callers.
- **Per-workspace SQLite history (ADR 0052):** `src/bun/agentThreads.ts` stores threads per workspace with gzipped blob deduplication, pin/unpin protection, delete, and one-time migration from legacy `localStorage` threads.
- **Isolated automation channel & shared primitives:** Tidy and Plan Assistant run on `channel: "automation"` separate from interactive chat, sharing canonical `isAllowedContextPath()` (`src/shared/paths.ts`) and CommonMark fence parsing (`src/shared/markdownFences.ts`).

## Assistant tab design

The Assistant tab in Palette is the single home for agent collaboration on a plan. Rather than a flat list of headings, it is organized into five clear cards so status and next actions are visible at a glance:

1. **Workflow header & primary actions:** Four-step status strip (`Plan doc`, `Build`, `Code`, `Tests`), primary action button (`New build`, `Carry on building`, `Rebuild changes`, `Review scripts`, `Fix drift with Agent`, `Resolve stuck units`, `Draft build in Agent`, or `Up to date`), secondary `Refine`, `Write plan doc`, and `Stop` buttons, and a compact model/cost line.
2. **Needs your input:** Open agent questions (with suggested answer chips and node jump links) and pending chart suggestions (`Accept all`, `Accept`, `Decline`), plus a collapsible history of answered decisions. Collapses cleanly when nothing awaits input.
3. **Build & code sync:** Five-colour node status breakdown (`Green`, `Yellow`, `Red`, `Blue`, `Grey`) with clickable jump chips, changes since the last build, live build-run progress and review actions when active, and the `Chart and code` drift report with `Refresh`.
4. **Tests & scenarios:** Always visible even before code is built. Shows total flowchart paths, interactive path walkthrough controls that light up the chart, linked test script status, and the test-script action.
5. **Plan doc:** Compact status card (`Approved`, `Out of date`, or `Not written`) with quick open link.

## Flowchart-first testing

The flowchart defines the largest, cleanest grouping of test cases for a STARLIMS process: every path from Start through the decisions to an End is an end-to-end scenario. Viewing tests from both the chart and each selected step helps analysts and developers see what scenarios exercise a step and which neighbouring steps are tested alongside it.

### Implemented now (from the chart, no model required)

- **Plain-English business test cases (`plan.tests`):** Analysts and developers can add, edit, and remove plain-English test cases (scenario, optional starting setup, and expected outcome) directly on any selected step, in the Plan inspector, or in the Assistant tab. Each edit is an undoable JSON text edit on `.plan.json` and feeds directly into generated STARLIMS test prompts.
- **Selected step `Tests` section:** Collapsible section inside `Selected step` and `Selected decision` showing custom step test cases (`+ Add test`), how many end-to-end flowchart journeys pass through that step (named by their key milestone actions rather than raw `yes`/`no` chains), decision branch splits, click-to-highlight chart preview, and the neighbouring steps tested alongside it.
- **Plan `Tests` section:** Collapsible summary in the Plan inspector showing all business test cases across the plan (`+ Add test` with optional step link), a one-click `Walk journeys on chart` bar, and a direct link to the generated STARLIMS test script if one exists.
- **Canvas journey walkthrough bar:** When any journey is highlighted (from Selected step, Plan, Assistant, or the `•••` menu), a compact floating bar at the top of the chart shows `Journey #N of M`, the milestone summary, Previous/Next stepping, and a Clear button.

### Scheduled for the next agent pass

- **Targeted STARLIMS test updates:** When a step, decision, or custom business test case changes, ask the agent to add or update only the affected test procedures in `<Plan>Tests.ssl` rather than rewriting the whole test file.
- **Manual STARLIMS run notes:** Since SSL runs inside STARLIMS, allow recording which journeys and business test cases were last verified in STARLIMS and flagging stale cases when a step turns Yellow.

## Open questions for the next agent pass

- **Single-step build scope:** When triggering an autonomous build from a single Grey or Yellow step, should the agent edit the owning procedure directly, or refresh the `.plan.md` first and confirm the diff?
- **Stage-level builds:** Should building a stage generate/update only procedures mapped to nodes in that stage while leaving neighbouring stages untouched?
- **Spec gate vs quick build:** Should `Trigger new build` automatically run a lightweight spec update when the chart has minor edits, or always stop for spec approval first?
- **Model selection & budget:** Keep local models as default for `Refine` and drafts (per `AGENTS.md`), and require explicit confirmation with an estimated unit count before running a paid model on a multi-unit build.
- **Review granularity:** Support accepting or rejecting changes per step/procedure inside `openReview` when multiple steps are rebuilt together.

## Related documents

- [Planning mode](PLANNING-MODE.md) — original five-stage planning architecture and file format.
- [Roadmap](ROADMAP.md) — overall project milestones and on-hold explorations.
- [ADR 0004](adr/0004-opencode-through-its-service-api.md) — opencode service boundary and tool restrictions.
- [ADR 0005](adr/0005-a-plan-is-a-document-of-its-own.md) — plan document model and code-as-source-of-truth rule.
- [ADR 0013](adr/0013-the-agent-is-told-the-work-a-question-is-for.md) — ticket context passed to agent turns.
- [ADR 0052](adr/0052-workspace-sqlite-storage-and-local-history.md) — per-workspace SQLite storage for history and agent threads.
- [ADR 0053](adr/0053-settings-editor-and-agent-customizations.md) — Settings editor, Agent Customizations, and MCP trust.
