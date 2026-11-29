# ADR 0054: Formatting and formatter-driven indentation are opt-in

**Status:** Accepted
**Date:** 2026-11-28
**Decided by:** the user, after testing live SSL editing and requesting that automatic formatting and automatic indentation be opt-in rather than enabled by default.

Refines [ADR 0036](0036-indentation-while-typing-is-asked-of-the-formatter.md) (keeps the formatter-backed indentation mechanism intact, changing its default from on to off).

## Context

- `formatOnSave` shipped enabled (`true`), causing `Ctrl+S` to rewrite modified SSL lines through `starlims-lsp` unless the user explicitly turned it off.
- `indentOnType` (ADR 0036) also shipped implicitly enabled (`!== false`), sending an async formatter request on every `Enter` and `;` and snapping indentation a moment after the keystroke — contributing to a bouncy typing feel when writing new SSL control-flow blocks.
- Users editing legacy or work-in-progress STARLIMS scripts should not have lines unexpectedly indented, dedented, or reformatted unless they explicitly ask for formatting (`Ctrl+Shift+I` / `Format`) or opt into automation in Settings.

## Decision

- **`formatOnSave` defaults to `false`** in `DEFAULT_SETTINGS` (`src/shared/protocol.ts`) and `defaultValueForSetting()` (`src/shared/settingsSchema.ts`).
- **`indentOnType` defaults to `false`** in `DEFAULT_SETTINGS`, `defaultValueForSetting()`, `Settings.tsx`, and `src/view/editor/sslIndent.ts` (strictly opt-in: runs only when `state.settings.indentOnType` is explicitly `true`).
- **When `indentOnType` is off,** Monaco uses `autoIndent: "keep"` so pressing `Enter` instantaneously keeps the current line's leading whitespace with zero async re-indentation or bounce.
- **Explicit formatting stays one click or shortcut away:** `Format` (`Ctrl+Shift+I`) and `Format Selection` continue to format on demand, and either automatic mode can be enabled per-User or per-Workspace in **Settings → Editor**.

## Consequences

- Fresh workspaces never rewrite or re-indent code behind the user's back on `Enter`, `;`, or `Ctrl+S`.
- Existing workspaces or user configs that explicitly set `"formatOnSave": true` or `"indentOnType": true` continue to opt in cleanly.
