# Feature: Settings, Themes & Customizations

- **Status:** `Active`
- **Area:** `src/bun/settings.ts`, `src/bun/customizations.ts`, `src/shared/{settingsSchema,styleProfile,houseStyle,oklchTheme,contrast,fonts,agentCustomizations,sslStarterPack,editorKeymap}.ts`, `src/view/{Settings,StyleProfile,uiScale}.*`, `src/view/settings/*`, `src/view/themes/*`
- **Last Verified:** `2026-12-14`
- **Related Docs:** [ADR 0006](../adr/0006-a-project-has-settings-a-readme-and-an-agents-file.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md), [ADR 0039](../adr/0039-the-code-editors-keys-can-be-changed-in-settings.md), [ADR 0041](../adr/0041-the-live-editors-keys-and-markdowns-follow-settings.md), [ADR 0053](../adr/0053-settings-editor-and-agent-customizations.md), [ADR 0054](../adr/0054-formatting-and-indentation-are-opt-in.md), [ADR 0057](../adr/0057-opencode-blended-customizations-and-hybrid-agent-runtime.md), [ADR 0058](../adr/0058-ssl-starter-pack-profile-aware-prompts-and-lsp-feedback-loop.md), [UI-DESIGN.md](../UI-DESIGN.md), [Multi-Root Workspaces](multi-root-workspaces.md), [Debugger & Data Source Runner](debugger-and-datasource-runner.md), [ADR 0002](../adr/0002-text-is-the-source-of-truth.md), [ADR 0003](../adr/0003-the-language-server-owns-ssl.md), [ADR 0004](../adr/0004-opencode-through-its-service-api.md), [ADR 0007](../adr/0007-design-is-held-to-a-standard-that-serves-starlims-work.md), [ADR 0008](../adr/0008-a-table-in-documentation-has-at-most-four-columns.md), [ADR 0009](../adr/0009-nothing-is-lost-or-destroyed-without-a-say.md), [ADR 0010](../adr/0010-everything-works-from-the-keyboard.md), [ADR 0023](../adr/0023-the-windows-graphics-and-menus-are-its-own.md), [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), [ADR 0034](../adr/0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md), [ADR 0036](../adr/0036-indentation-while-typing-is-asked-of-the-formatter.md), [ADR 0050](../adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md), [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md), [ADR 0055](../adr/0055-pluggable-debugger-and-data-source-runner.md), [ADR 0056](../adr/0056-multi-root-workspaces.md)

---

## 1. Purpose & Scope

**Problem solved:** STARLIMS developers need layered, hand-editable preferences (User, `project.toml`, Workspace, and per-Folder), a calm WCAG AA color and typography system across 27 built-in themes plus VS Code JSON theme imports, a dedicated SSL language-server Style Profile dialog, rebindable Global/Code-Editor/Markdown shortcuts, and a file-first Agent Customizations hub (Instructions, Skills, Custom Agents, Prompt Files, and trust-gated MCP Servers) that prevents untrusted repositories from silently executing binaries, overriding remote servers, or incurring paid model charges.

**Non-goals (explicitly out of scope):**
- Implementing SSL formatting or linting rules inside SSL Studio; `StyleProfile` and `HOUSE_STYLE` only choose options owned by `starlims-lsp` (ADR 0003).
- Writing back to `.ssl-studio/project.toml`; the IDE reads `project.toml` as a settings layer but never rewrites it (ADR 0006).
- Storing credentials, API tokens, or the opencode service password inside `settings.json`, SQLite, or `localStorage`.
- Owning Debugger backend semantics (`DebugSettingsSection.tsx` is cross-linked to [Debugger & Data Source Runner](debugger-and-datasource-runner.md)) or multi-root workspace Folder management mechanics (cross-linked to [Multi-Root Workspaces](multi-root-workspaces.md)).
- Auto-trusting workspace MCP servers or executing autonomous agent skill discovery on local models (ADR 0053).

---

## 2. Current Behavior

Observable, testable requirements backed by ADRs `0006`, `0027`, `0039`, `0041`, `0053`, `0054`, [UI-DESIGN.md](../UI-DESIGN.md), and confirmed user decisions (Q1–Q7).

| ID | Behavior | Trigger | Expected outcome |
| --- | --- | --- | --- |
| `REQ-01` | Layered settings | Load / save setting | Merges `DEFAULT < User < project.toml < Workspace < Folder`; User `agentModel` wins over project. |
| `REQ-02` | Settings surface | `Ctrl+,` / menu | Opens center tab (`CenterTabStrip`) with workspace open; falls back to `<Modal>` on Welcome. |
| `REQ-03` | Scope tabs & notes | Switch scope tab | Shows `User`, `Workspace`, and multi-root `Folder` tabs with modified counts and override pills. |
| `REQ-04` | Search & filters | Type or funnel menu | Filters settings by text plus `@modified`, `@user`, `@workspace`, `@folder`, `@security` chips. |
| `REQ-05` | Per-setting reset | Click row Reset | Shows accent left gutter on modified rows; Reset clears active scope via `null` patch. |
| `REQ-06` | Settings (JSON) | Toggle `JSON` btn | Edits raw `settings.json` with live line/col errors, Format, Revert, Open File, and `Ctrl+S`. |
| `REQ-07` | OKLCH 5x5 themes | Pick Tone/Material | Generates 25 WCAG AA palettes (`5 Tones x 5 Materials`) plus `System` OS dark/light sync. |
| `REQ-08` | Classic & import | Select / `Import…` | Supports `Studio Dark`/`Light` and desktop `.json`/`.jsonc` import applied to User scope. |
| `REQ-09` | Fonts & UI scale | Font / scale ctrl | Applies sanitized `--ui-font`, `--code-font`, `--read-font`, `--ui-scale`, and `--code-size`. |
| `REQ-10` | Editor & MD prefs | Toggle / edit field | Applies opt-in `formatOnSave`/`indentOnType`, SQL dialect, rulers, CSV badges, MD Live & folders. |
| `REQ-11` | Style Profile | `Style Profile…` | Edits `stylePreset`, `ssl.*` per User/Workspace/Folder (multi-root), and live LSP preview. |
| `REQ-12` | Agent settings UI | Agent & AI section | Edits User-only model, ownModels, reasoning variant, service toggle, URL & server JSON. |
| `REQ-13` | History & limits | Storage section | Shows SQLite history stats, all-RO-gated `Clear Unpinned…`, and scoped house-style `limits`. |
| `REQ-14` | Unified shortcuts | Keyboard section | Lists Global, Code Editor (`Ctrl+K` chords, hidden if unreadable), and Markdown shortcuts. |
| `REQ-15` | Live editor keys | Rebind editor key | Syncs 1-press Code Editor bindings to Live editor; resolves Markdown > Editor > Shell order. |
| `REQ-16` | Customizations hub | Open Customizations | Opens center tab (or modal) for Rules, Skills, Agents, Prompts, MCP & live opencode catalog. |
| `REQ-17` | Customization CRUD | New / Edit / Copy | Creates in `.opencode/`/`~/.config/opencode/` by default; Structured/Raw editor, copy & assets. |
| `REQ-18` | MCP server CRUD | Add/Edit/Toggle/Del | Manages `stdio`/`http`/`sse` in `mcp.json`/`.mcp.json`; discovers `opencode.json` read-only. |
| `REQ-19` | MCP trust gate | Save/Trust WS MCP | Workspace MCP starts untrusted; trust binds SHA-256 fingerprint and auto-revokes on any change. |
| `REQ-20` | Opencode config | Save/Delete/Reload | Merges strict v2 `mcp.servers` + non-`.opencode` bridges into overlay & triggers live reload. |
| `REQ-21` | SSL Starter Pack | Starter Pack pick | Installs 28 curated skills/agents/commands/rules into User/WS w/ skip-existing & RO guards. |
| `REQ-22` | SSL MCP helper | Connect MCP btn | Picks local `ssl-mcp-server` dir, validates entry (`node`/`bun`), saves to User `mcp.json`. |

**Behavioral details:**
- For `REQ-01`, `SettingsStore.load()` layers `DEFAULT_SETTINGS < User (~/.config/ssl-studio/settings.json) < Primary project.toml < Workspace (.ssl-workspace or Primary .ssl-studio/settings.json) < Folder (.ssl-studio/settings.json)` and merges `HOUSE_STYLE` beneath `ssl` unless `stylePreset === "server"`. The sole reverse-precedence rule is `agentModel`: a built-in local model from `project.toml` (`isLocalModelRef(chosen.agentModel)` restricted strictly to `ollama`, `lmstudio`, `llama.cpp`, `llamacpp`, `local`) applies only when User `agentModel` is empty; `agentOwnModels` and non-local/workspace `agentModel` values are never honored from repository files. Multi-root Folder routing and read-only layout fallback follow [Multi-Root Workspaces](multi-root-workspaces.md).
- For `REQ-02`, `openSettings(arg)` supports special routes: `"__json__"` opens JSON mode, `"keyboard"` focuses Keyboard Shortcuts, `"debug"` focuses Debugger & Runner, and any other string pre-fills the search box. Under `Split Warm` (`oklch:split:*`), Settings and Customizations — including their active virtual tab and `.editor-sheet` frame — remain dark-chrome (consistent with modals, panels, and IDE chrome).
- For `REQ-03` and `REQ-05`, the `User` tab displays User's own setting values (`scopeDisplayedSettings`) rather than higher-layer Workspace/Folder overrides (preventing checkbox snapback while keeping `"Also modified in Workspace/Folder"` pills), and `isSettingDefinedInScope("theme", layers, scope)` treats any explicitly defined `theme` or `themeMaterial` in `workspace` or `folder` scope (including overriding a User theme back to `"system"`) as modified so the modified left gutter, Reset button, `"Overrides User setting"` badge, tab counts, and `@modified`/`@workspace`/`@folder` filters stay accurate. Nested read-only `.ssl-studio` folders lock their owning scope (`isFolderSettingsReadOnly`), `AgentSettingsSection` locks in both `Workspace` and `Folder` scopes (`props.scope !== "user"`), and Keyboard Shortcuts displays its User-scope note in both non-User scopes.
- For `REQ-06`, `SettingsJsonEditor` enables `Open File` only when `readFile().inWorkspace` is true (hiding it for `.ssl-workspace` files stored outside open folders), reloads when `workspaceFile` changes (`Save Workspace As…`), live-syncs clean drafts (or flags dirty drafts with a Reload banner) on external settings edits, and honors backend `readOnly` flags. Saving `Settings (JSON)` triggers `syncLivePreviewMode()` when `livePreview` changed, runs `session.configure()` and `setHouseIndentEverywhere()` on Folder/Workspace saves (and User saves when `lspPath` did not change), in `user` scope triggers `restartLsp()` when `lspPath` changed (otherwise `refreshInfo()`), resets the Agent chat session if `agentModel` changed, and clears in-memory debug auth secrets if `debugServerUrl` or `debugServerAuthMode` changed. Saving `.ssl-studio/settings.json` or `.ssl-workspace` in a regular editor tab or modifying them on disk also reloads `loadSettings()`. Writing `Settings (JSON)` reformats JSON with 2-space indentation, drops `null`/`undefined` and prototype-polluting keys, and reports stripped `USER_ONLY_SETTINGS` keys in a toast.
- For `REQ-07` and `REQ-08`, `applyTheme()` writes all 44 CSS custom properties, sets `data-theme`, `data-editor-theme`, and `colorScheme`, updates Monaco theme `"studio"`, mirrors `.mtk*` rules into `#studio-code-tokens` for CodeMirror code blocks, overwrites `menu.*` tokens with chrome colors, and shapes Monaco's Shadow DOM menus (`MENU_SHAPE`). Clicking `Import…` in Settings copies the chosen regular file (`<= 2 MB`, ID capped to 250 chars so `<id>.json` fits `NAME_MAX`, symlink-confined) to `~/.config/ssl-studio/themes/<id>.json` and applies `"theme": "custom:<id>"` to `User` scope so workspace/folder settings never reference machine-local theme files; `themes()` skips oversized or escaping symlink entries cleanly.
- For `REQ-09` and `REQ-10`, `fontSize` clamps consistently to `8..40px` across backend `SETTING_RULES`, `Settings.tsx`, and `App.tsx`; resetting `codeFont` to default updates open code and Diff/Review editors back to `DEFAULT_CODE_FONT`. Scoped quick-toggle/zoom commands (`updateScopedSetting`: `uiScale`, `wordWrap`, `menuBar`, `livePreview`, `markdownReadingHighlight`) target the controlling Folder or Workspace override when present and refuse cleanly without mutating User when that controlling scope is read-only. `csvTable`'s inline `Reset rules` button writes `cloneCsvTableConfig(DEFAULT_CSV_TABLE_CONFIG)` into the active scope while the row's Reset icon clears `csvTable` with `null`.
- For `REQ-11`, `StyleProfile` exposes `For me (every project)` (`user`), `For this project` (`workspace`), and in multi-root workspaces a `For a folder` (`folder`) scope with folder selector, loading/saving per-folder `ssl` & `stylePreset` while enforcing `scopeLocked()` on read-only Workspace or Folder scopes (including nested RO `.ssl-studio`), isolating `For this project` from secondary-folder `state.settings.ssl`, preventing stale `reload()` replies from clobbering optimistic writes, and running both `session.configure()` and `setHouseIndentEverywhere()` on Folder saves. `Clear overrides` writes `{ ssl: {} }` (re-checking workspace reset epoch, workspace identity, folder membership, and RO after confirmation), `(project: …)` / `(folder: …)` annotations show higher-layer overrides, `Rules` lists `ssl.diagnostics.rules` + live LSP codes, and the `LateSamples` LSP preview debounces `150ms` using a scratch URI scoped to the selected folder when editing `For a folder`.
- For `REQ-13`, `StorageLimitsSection` reads effective `limits` from the active scope view (`shownSettings()`), displays `settingScopeNote("limits", ...)`, reverts empty or invalid/`badInput` inputs back to the current/inherited value (requiring explicit `0` to disable an advisory limit), and disables `Clear Unpinned…` only when all open workspace folders are read-only (`areAllWorkspaceFoldersReadOnly()`), allowing mixed RO/writable workspaces to clear unpinned snapshots in writable folders while preserving pinned checkpoints and read-only folders.
- For `REQ-14`, `Keyboard Shortcuts` is hidden under `All Settings` unless explicitly selected in the TOC or matched by a non-empty search query, uses `@container kb` breakpoints with an `auto` Actions column so `[Set]`/`[Clear]` never clip at wide or narrow layouts, and hides Code Editor rows when `baseEditorKeys()` is `null` (ADR 0039).
- For `REQ-16` and `REQ-17`, `CustomizationsStore.list()` discovers `.opencode/{skills,agents,commands,rules}`, `~/.config/opencode/{skills,agents,commands,rules}`, `.agents/{skills,agents,prompts,rules}`, `.github/{copilot-instructions.md,skills,agents,prompts,instructions}`, `AGENTS.md`, `docs/knowledge/prompts`, `~/.config/ssl-studio/{skills,agents,prompts,rules}`, `~/.agents/{skills,agents,prompts,rules}`, and read-only `~/.claude/skills` plus read-only `opencode.json` MCP entries (skipping `README.md`/`index.md` and files `> 512 KB`; ADR 0057). New files default to opencode-first paths (`.opencode/` workspace, `~/.config/opencode/` user) with optional `storage` override. The UI provides a `Structured | Raw Markdown` drawer (`serializeCustomizationDocument` with Agent mode/profile/model/skill pickers, Prompt command/`$ARGUMENTS` insert, Instruction `applyTo` presets, and Skill `references/`/`scripts/` asset inspection), `To User`/`To Workspace`/`Duplicate` actions (`customizationDuplicate`), live `opencode` runtime badges & `Reload opencode`, hides Delete on `AGENTS.md`/`copilot-instructions.md`/`docs/knowledge/prompts/*`/read-only items, locks nested read-only `.opencode`/`.ssl-studio` folders, guards async prompts against workspace switches, refuses to recursively remove any skill directory enclosing a workspace root or read-only folder, follows safe in-root symlinks while blocking escapes, and refuses to overwrite OS read-only (`0o444`) customization or MCP files.
- For `REQ-18` and `REQ-20`, workspace MCP discovery deduplicates by ID with `.ssl-studio/mcp.json` winning over `.mcp.json` (and read-only `opencode.json(c)` / `.opencode/opencode.json(c)` entries surfaced distinctly), while edits/deletes of existing `.mcp.json` entries update `.mcp.json` in place. Remote MCP URLs reject embedded credentials (`user:pass@`) and validation errors never echo raw URL strings; `setMcpTrust()` refuses to overwrite corrupt/non-object `mcp-trust.json` and re-verifies workspace identity inside the serialized queue. Editing an MCP server in `CustomizationsView` preserves its existing `env` and `headers` untouched and parses/formats shell-quoted `args` so arguments containing spaces round-trip cleanly. `mergeMcpIntoOpencodeConfig()` / `buildOpencodeConfigOverlay()` emit strict `opencode v2` `{ mcp: { servers: { <id>: ... } } }` (without invalid `enabled` keys; User MCP servers take precedence over Workspace collisions), scan all workspace and ancestor `opencode.json(c)` / `.opencode/opencode.json(c)` files (JSONC + V1 `mcp.<id>` + V2 `mcp.servers.<id>`) to explicitly override untrusted, disabled, shadowed, conflicting, or non-regex-key workspace entries with `disabled: true` under their exact raw keys, fail closed with `OPENCODE_DISABLE_PROJECT_CONFIG=1` if an existing workspace/ancestor `opencode.json*` file is oversized (`> 4 MiB`), unreadable, symlink-escaped, unparseable, uses `{file:...}` macros anywhere or `{env:...}` in object keys, or contains unsafe prototype/empty/V1-collision keys (and refuse trust for any workspace MCP server containing `{file:...}` or `{env:...}` dynamic macros), and bridge non-`.opencode` skills, instructions, agents, and commands into `OPENCODE_CONFIG_CONTENT` (omitting any bridged entry or path containing `{file:...}` or `{env:...}` so opencode never expands host files or process env secrets from workspace Markdown); customization mutations trigger `syncAgentConfig()` and `agent.reload()`. On the shared browser host (`src/bun/web.ts`), non-layout settings saves, theme imports, and customization/MCP updates broadcast `settingsChanged` / `customizationsChanged` to sibling tabs only so other open tabs sync automatically while preserving local panel layout.
- For `REQ-21` and `REQ-22` (ADR 0058), `CustomizationsView` exposes a topbar `Starter Pack` action (showing `(installed/total)` when items are missing) that opens a VS Code-style `quickPick()` to install the curated 29-item STARLIMS 12 Starter Pack (13 skills, 5 personas, 8 `/slash` commands, 3 `applyTo` rules from `src/shared/sslStarterPack.ts`; zero `{file:...}`/`{env:...}` macros, all ` ```ssl ` examples validated against pinned `starlims-lsp`) into User (`~/.config/opencode/`) or Workspace (`.opencode/`) scope via `customizationInstallStarterPack`, skipping existing files by default (explicit `overwrite: true` requires a `danger` confirmation) and preflighting nested RO folders, OS `0o444` files, and escaping symlinks before writing any file. In the MCP Servers tab, `Connect ssl-mcp-server…` opens a native folder picker (or path prompt in browser host), validates the selected checkout/entrypoint via `detectSslMcpServerEntry()` (`dist/index.js` under `node`, `bin/ssl-mcp-server.ts` or `src/index.ts` under `bun`, or parent `ssl-style-guide` checkouts), and saves `ssl-reference` (`allowTools: true`) strictly into User `~/.config/ssl-studio/mcp.json` via `mcpSetupSslServer`, syncing config, reloading opencode, and broadcasting `customizationsChanged` to sibling tabs.

---

## 3. Contracts, Settings & Knobs

Feature-owned knobs (`KNOB-*`) and contracts (`CTR-*`). Debugger settings (`debugDefaultBackend`, `debugServerUrl`, `debugServerAuthMode`, `debugAdapterCommand`, `debugAdapterArgs`) are owned by [Debugger & Data Source Runner](debugger-and-datasource-runner.md), and multi-root folder flags/order are owned by [Multi-Root Workspaces](multi-root-workspaces.md).

| ID | Knob / Contract | Values / Default | Rules & bounds |
| --- | --- | --- | --- |
| `KNOB-01` | `theme` & material | `system` + `walnut` | `system`, `oklch:<tone>:<mat>` (5x5), `dark`, `light`, `custom:<id>` (imports save User). |
| `KNOB-02` | `uiScale`/`fontSize` | `1` / `13` (def) | `uiScale` `0.8..1.6` step `0.1`; `fontSize` `8..40px` across backend, Settings UI, and App. |
| `KNOB-03` | Font stack slots | `""` (system def) | `uiFont`, `codeFont`, `readFont`; curated presets or custom local family; sanitized. |
| `KNOB-04` | `menuBar` | `true` (def), bool | Shows/hides top menu bar across window; scope any. |
| `KNOB-05` | Opt-in formatting | `false`, `tsql` def | `formatOnSave` (`false`), `indentOnType` (`false`, ADR 0054), `sqlDialect` (`tsql`/`plsql`). |
| `KNOB-06` | Editor display | See defaults | `minimap` (`true`), `wordWrap` (`false`), `inlayHints` (`true`), `ctrlClickAddsCursor` (`true`). |
| `KNOB-07` | Rulers & CSV | `true`, `10`, badges | `rulers` (`true`), `rulerMargin` (`0..60`, def `10`), `csvTable` (`badgeFormatting` + rules). |
| `KNOB-08` | Markdown & Docs | `true`, `""` (def) | `livePreview` (`true`), `markdownReadingHighlight` (`true`), attach/template dirs, `importCommentNames`. |
| `KNOB-09` | SSL & Style | `house`, `{}`, `""` | `stylePreset` (`house`/`server`), `ssl` (User/WS/Folder), User-only `lspPath` (restarts LSP). |
| `KNOB-10` | Agent AI knobs | `""`, `[]`, `false` | User-only `agentModel`, `agentOwnModels`, `agentReasoningVariant`, `agentUseBackgroundService`, URL/JSON. |
| `KNOB-11` | House limits | `51200/400/3` (def) | `limits.{bytes,codeLines,historyEntries}` (`>= 0`; explicit `0` = off; empty reverts). |
| `KNOB-12` | Keybinding maps | `{}` (User-only) | `keys`, `editorKeys` (1/2-press `Ctrl+K`), `markdownKeys` (1-press); `""` unbinds. |
| `KNOB-13` | Settings filters | `all`, `""`, UI | `@modified`/`@user`/`@workspace`/`@folder`/`@security`, TOC category, JSON toggle, kb ctx. |
| `KNOB-14` | Customizations UI | `skills`, `all`, `""` | 5 tabs, scope filter, search, Structured/Raw drawer, duplicate/promote, asset viewer, Reload. |
| `KNOB-15` | MCP server knobs | `stdio`, untrusted | `transport` (`stdio`/`http`/`sse`), cmd/quoted args/env or url/headers, `disabled`/`allowTools`. |
| `CTR-01` | `USER_ONLY` list | 15 security keys | `USER_ONLY_SETTINGS` equals `USER_ONLY_SETTING_KEYS`; stripped on non-User load/save/write. |
| `CTR-02` | Schema type rules | `SETTING_RULES` | `checked()` drops wrong types & clamps numbers; unknown/raw values stay intact on `save()`. |
| `CTR-03` | Atomic & perms | `atomicWrite()` | Temp + `O_NOFOLLOW` + rename; follows safe symlinks; respects OS RO; `0o600` private files. |
| `CTR-04` | Settings RPC API | `BackendApi` | `settings`, `saveSettings`, `settingsFile`, `saveSettingsFile`, `themes`, `importTheme`. |
| `CTR-05` | Customizations RPC | `BackendApi` | `customizations`, `customization{Read,Save,Create,Duplicate,Delete,InstallStarterPack,*}`, `mcp*`. |
| `CTR-06` | Path confinement | Allowed roots only | Lexical + realpath check inside allowed customization dirs; `.md` only; `<= 512 KB`; safe slug. |
| `CTR-07` | MCP fingerprint | SHA-256 v2 JSON | Binds `(root, id, transport, command, args, env, url, headers, allowTools)` in `0o600` trust map. |
| `CTR-08` | 27-theme WCAG AA | 25 OKLCH + 2 Classic | Emits 44 CSS vars; `>= 4.5:1` text, `>= 3.0:1` edges; Split Warm keeps Settings dark-chrome. |
| `CTR-09` | Theme/font safety | Sanitized inputs | Strips `studio`/polarity, bad hex/fontStyle/tokens; `resolveFontStack` blocks CSS inject. |
| `CTR-10` | Keymap contract | `editorKeymap.ts` | `EDITOR_COMMANDS`/`MARKDOWN_COMMANDS` align with menus; rejects bare & OS-editing shortcuts. |
| `CTR-11` | A11y & narrow UI | WCAG & `<= 620px` | Keyboard-operable tabs/filters/capture, `:focus-visible`, Codicons, `@container` collapse. |
| `CTR-12` | Secret boundary | Private `0o600` | User `mcp.json`/`mcp-trust.json` `0o600`; remote `agentServerUrl` needs `https:` + password. |

**Cross-cutting links:**
- Multi-root 3-tier settings (`Folder` scope, `@folder`, untitled Primary sharing): [Multi-Root Workspaces](multi-root-workspaces.md)
- Debugger settings controls (`DebugSettingsSection.tsx`, `debug*` keys, session auth secret clearing): [Debugger & Data Source Runner](debugger-and-datasource-runner.md)
- Shared IPC protocol & `Settings` / `DEFAULT_SETTINGS` / `BackendApi` types: `src/shared/protocol.ts`
- OKLCH tone/material curves, Folio Bento chrome, and typography policy: [UI-DESIGN.md](../UI-DESIGN.md), [ADR 0027](../adr/0027-folio-bento-shell-and-oklch-themes.md)
- SQLite local history retention, compaction, and plain-file dotfile rules: [ADR 0052](../adr/0052-workspace-sqlite-storage-and-local-history.md), `.agents/skills/ssl-studio-storage/SKILL.md`
- UI precedents, Solid 2.0.3 idioms, Codicons, and 27-theme WCAG AA standard: [ADR 0032](../adr/0032-design-precedents-and-interaction-standards.md), `.agents/skills/ssl-studio-ui-standards/SKILL.md`

---

## 4. States & Failure Modes

Lifecycle states (`STATE-*`) and validation/error recovery modes (`ERR-*`).

| ID | State / Trigger | Expected | Recovery |
| --- | --- | --- | --- |
| `STATE-01` | No workspace open | `<Modal>` fallback | Workspace/Folder tabs disabled; User settings & customizations remain editable. |
| `STATE-02` | Workspace open | `CenterTabStrip` | Settings (`Ctrl+,`) & Customizations open as center tabs; `openSettings` routes work. |
| `STATE-03` | Concurrent saves | Serialized writes | Backend `Serial` orders writes; `saveSetting` syncs `WORKED_OUT_HERE` & drops stale replies. |
| `STATE-04` | OS theme changes | Live media sync | Under `theme: "system"`, `prefers-color-scheme` changes update OKLCH tone immediately. |
| `STATE-05` | Read-only scope | Locked w/ escapes | Locks scope writes while keeping `Edit in User`, `Switch to User`, nav links & Shortcuts active. |
| `STATE-06` | External change | Reload & sync | `project.toml`, `StyleProfile`, commands & workspace switches refresh layers & close stale forms. |
| `STATE-07` | StyleProfile view | Live LSP sample | Debounces `150ms` and colorizes formatted sample; shows hint when LSP/folder unavailable. |
| `STATE-08` | Shortcut capture | Keydown listener | Captures 1-press or `Ctrl+K` chord; `Esc`/click cancels; conflicts confirm via `choose()`. |
| `STATE-09` | MCP trust flow | Untrusted -> Trust | New/edited WS MCP disables `allowTools` until trusted; any edit revokes trust automatically. |
| `ERR-01` | Corrupt JSON file | Report & preserve | Reports file + line/col once (`problems`), uses defaults/other layers, refuses overwrite. |
| `ERR-02` | Invalid JSON edit | Inline alert | `SettingsJsonEditor` blocks save; backend `writeFile()` rejects invalid syntax or non-object. |
| `ERR-03` | OS RO file / dir | Named refusal | `atomicWrite()` refuses RO files & unwritable dirs by name; keeps original file & mode. |
| `ERR-04` | Escape / bad slug | Reject mutation | Blocks escaping symlinks, outside-root customization paths, invalid slugs, & `..` folders. |
| `ERR-05` | Malformed theme | Sanitize/fallback | `importTheme()` rejects bad JSONC/non-object; `applyTheme()` strips invalid colors/tokens. |
| `ERR-06` | Bad Agent input | Inline error toast | Rejects malformed model, non-HTTPS/credentialed URL, non-object JSON config; snaps draft back. |
| `ERR-07` | Malformed MCP | Preserve & reject | Refuses to clobber invalid/oversized `mcp.json`; rejects bad ID/transport/URL; keeps siblings. |
| `ERR-08` | Disallowed key | Inline alert | Refuses bare letters, OS editing keys, macOS bare `Ctrl+<letter>`, non-US editor keys. |
| `ERR-09` | Failed save | Rollback state | `saveSetting()` notifies error and reconciles `state.settings` to disk or `knownSaved`. |
| `ERR-10` | Browser import | Early return note | Browser host notifies desktop-only limitation and returns early without calling `importTheme`. |

---

## 5. Design Deltas

Append-only log of changes from the initial design.

| Date | Change | Replaced | Why |
| --- | --- | --- | --- |
| `2026-12-01` | Initial brownfield | — | Drafted from ADRs `0006/0027/0039/0041/0053/0054`, `UI-DESIGN.md`, and code. |
| `2026-12-01` | Confirmed Q1-Q7 | Draft & B1-B9 | Locked 8..40px font, Folder StyleProfile, User importTheme, MCP preserve, RO escapes & sync. |
| `2026-12-01` | QA Pass 1 ratchets | D1-D5 gaps | Pre-save JSON diff, livePreview Reset, StyleProfile folder hints & reload, theme select fallback. |
| `2026-12-01` | QA Pass 2 ratchet | N1 untitled dup | Suppress duplicate `(folder: …)` badges when untitled multi-root Primary shares workspace settings. |
| `2026-12-05` | Cycle 2 ratchets | DEF-1..14 gaps | Nested-RO/0o444, User display, JSON sync, Solid 2 fixes, fontStyle, Split Warm tab, all-RO Clear. |
| `2026-12-05` | Cycle 2 Pass 2 fix | N-1, N-2 edges | Isolate JSON external sync from scope reloads (loading/draft); allow writable .mcp.json edits. |
| `2026-12-06` | Cycle 2 Pass 4 fix | N-3..N-6 gaps | Hoist JSON folderRoot memo, yield Ctrl+S to JSON/drawer, Revert reload, untracked setHouseIndent. |
| `2026-12-08` | Cycle 3 ratchets | C3-1..C3-12 gaps | StyleProfile resets, symlink RO, kb/narrow CSS, disk reload, MCP trust/creds, theme cap, tab sync. |
| `2026-12-14` | ADR 0057 blend | opencode v2.5.1 | Opencode-first storage, Structured/Raw drawer, assets, copy/promote, v2 `mcp.servers` & 15 keys. |
| `2026-12-14` | ADR 0058 starter | Starter & MCP | Added 28-item SSL Starter Pack installer (QuickPick, skip-existing) & User `ssl-mcp-server` helper. |
| `2026-12-24` | Low-window profile | 81px settings list | Settings keep `210px`; under `760px` high the sample shrinks, or stands beside them from `860px` wide. |
| `2026-12-25` | Explorer follows | No such setting | `explorerFollowsFile`, on: the tree opens to the file in front (ADR 0084). |
| `2026-12-25` | Layout | Was a setting | Where the panels stand is no setting any more (ADR 0083). |
| `2026-12-25` | Active ticket | In the project | Kept on this computer; it goes from a settings file that is written (ADR 0087). |
| `2026-12-26` | Paths in settings | Typed only | Both project folders and the language server have a "Browse…" button (ADR 0092). |
| `2026-12-26` | Settings opened | No keyboard | Its search box has the keyboard, as in VS Code; so has that of Customizations. |
| `2026-12-28` | Unsaved JSON | Lost on leaving | Kept as typed, after a restart too, and its scope says so; one text for one file (`REQ-06`). |
| `2026-12-28` | Unsaved skills, MCP | Lost on leaving | Kept as unsaved files are, with a sign on tab, section and card (`REQ-17`, `REQ-18`). |
| `2026-12-28` | Changed meanwhile | Written over | JSON, skills and servers ask the same: overwrite, reload, or cancel (`REQ-06`, `REQ-17`). |
| `2026-12-28` | Windows line ends | Unsaved for good | Text that is taken back is clean, and a skill is saved with its own line ends (`REQ-17`). |
| `2026-12-28` | Gone file, Revert | Save was off | Save stays on and puts the file back, as the notice says (`REQ-17`). |
| `2026-12-28` | Back to the default | Stayed in the file | Taken out of one's own file; in a project's it stands until it is reset (`REQ-01`). |
| `2026-12-28` | Open text, no file | “No … found yet” | An empty list says nothing under an open text of its kind (`REQ-17`). |
| `2026-12-28` | Number of a setting | Keyboard on nothing | After Enter the keyboard stays in its box (`REQ-09`). |
| `2026-12-28` | Skill is closed | Keyboard elsewhere | “Close editor” leads back to the button that opened it (`REQ-17`). |

---

## 6. Verification & Traceability

Default-FAIL traceability matrix. Status becomes `PASS` only after observed test execution and independent `qa-evaluator` verification.

| ID | Status | Layer | Proof / note |
| --- | --- | --- | --- |
| `REQ-01` | `PASS` | `unit, pairwise` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-02` | `PASS` | `unit, live-ui` | `test/settingsViewAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `REQ-03` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-04` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `REQ-05` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `REQ-06` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-07` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-08` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-09` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-10` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-11` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-12` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-13` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-14` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-15` | `PASS` | `unit` | `test/settingsAssurance.test.ts`, `test/liveEditorKeys.test.ts` |
| `REQ-16` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-17` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `REQ-18` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `REQ-19` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `REQ-20` | `PASS` | `unit, contract` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `REQ-21` | `PASS` | `unit, live-ui` | `test/sslStarterPackAndPromptsAssurance.test.ts` (real `starlims-lsp` + live 4-pt UI) |
| `REQ-22` | `PASS` | `unit, live-ui` | `test/sslStarterPackAndPromptsAssurance.test.ts` (User-scope MCP + live 4-pt UI) |
| `KNOB-01` | `PASS` | `pairwise, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `KNOB-02` | `PASS` | `pairwise, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `KNOB-03` | `PASS` | `pairwise, live-ui` | `test/settingsAssurance.test.ts`, `test/r9bThemesContrastFonts.test.ts` |
| `KNOB-04` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/savesAtOnce.test.ts` |
| `KNOB-05` | `PASS` | `pairwise` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `KNOB-06` | `PASS` | `pairwise` | `test/settingsAssurance.test.ts`, `test/pass3LowsBackendFiles.test.ts` |
| `KNOB-07` | `PASS` | `pairwise` | `test/settingsAssurance.test.ts`, `test/houseStyle.test.ts` |
| `KNOB-08` | `PASS` | `pairwise` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `KNOB-09` | `PASS` | `pairwise, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `KNOB-10` | `PASS` | `pairwise, live-ui` | `test/settingsAssurance.test.ts`, `test/r1bSettingsHistoryHost.test.ts` |
| `KNOB-11` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `KNOB-12` | `PASS` | `pairwise` | `test/settingsAssurance.test.ts`, `test/editorKeymap.test.ts` |
| `KNOB-13` | `PASS` | `pairwise, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `KNOB-14` | `PASS` | `pairwise, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `KNOB-15` | `PASS` | `pairwise, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `CTR-01` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `CTR-02` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/pass3LowsBackendFiles.test.ts` |
| `CTR-03` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/pass4LowsBackendFiles.test.ts` |
| `CTR-04` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/multiRootAssurance.test.ts` |
| `CTR-05` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/sslStarterPackAndPromptsAssurance.test.ts` |
| `CTR-06` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `CTR-07` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `CTR-08` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `CTR-09` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/r9bThemesContrastFonts.test.ts` |
| `CTR-10` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/editorKeymap.test.ts` |
| `CTR-11` | `PASS` | `contract, live-ui` | `test/settingsViewAssurance.test.ts`, `test/r9cCssLayoutA11y.test.ts` |
| `CTR-12` | `PASS` | `contract` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `STATE-01` | `PASS` | `state-machine` | `test/settingsViewAssurance.test.ts` |
| `STATE-02` | `PASS` | `state-machine` | `test/settingsViewAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `STATE-03` | `PASS` | `state-machine` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `STATE-04` | `PASS` | `state-machine` | `test/settingsViewAssurance.test.ts`, `test/r9bThemesContrastFonts.test.ts` |
| `STATE-05` | `PASS` | `state-machine` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `STATE-06` | `PASS` | `state-machine` | `test/settingsViewAssurance.test.ts` |
| `STATE-07` | `PASS` | `state-machine` | `test/settingsViewAssurance.test.ts`, `test/solid2AuditPanels.test.ts` |
| `STATE-08` | `PASS` | `state-machine` | `test/settingsViewAssurance.test.ts`, `test/editorKeymap.test.ts` |
| `STATE-09` | `PASS` | `state-machine` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `ERR-01` | `PASS` | `unit` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `ERR-02` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts`, `test/settingsAndCustomizations.test.ts` |
| `ERR-03` | `PASS` | `unit` | `test/settingsAssurance.test.ts`, `test/pass4LowsBackendFiles.test.ts` |
| `ERR-04` | `PASS` | `unit` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `ERR-05` | `PASS` | `unit` | `test/settingsAssurance.test.ts`, `test/settingsViewAssurance.test.ts` |
| `ERR-06` | `PASS` | `unit, live-ui` | `test/settingsAssurance.test.ts` |
| `ERR-07` | `PASS` | `unit` | `test/settingsAssurance.test.ts`, `test/r6aAgentAndGitBackend.test.ts` |
| `ERR-08` | `PASS` | `unit` | `test/settingsAssurance.test.ts`, `test/keys.test.ts` |
| `ERR-09` | `PASS` | `state-machine` | `test/settingsViewAssurance.test.ts` |
| `ERR-10` | `PASS` | `unit, live-ui` | `test/settingsViewAssurance.test.ts` |

---

## 7. Open Questions & Ambiguities

- None. All Phase 1 questions (Q1–Q7) were confirmed by the user on 2026-12-01 and incorporated into Sections 1–4 above.
