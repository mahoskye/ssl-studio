# ADR 0059: Capability-Gated LSP Code Actions, Document Highlight, Selection Range & Rule Sync

- **Status:** Accepted; amended 2026-12-16 (see [Amendments](#amendments)); compatibility with `starlims-lsp 0.33.1` superseded by [ADR 0060](0060-only-current-versions-are-supported.md)
- **Date:** 2026-12-14
- **Related:** [ADR 0002](0002-text-is-the-source-of-truth.md), [ADR 0003](0003-the-language-server-owns-ssl.md), [ADR 0058](0058-ssl-starter-pack-profile-aware-prompts-and-lsp-feedback-loop.md), [LSP-REQUESTS.md](../LSP-REQUESTS.md)

## Context

Phase A ([ADR 0058](0058-ssl-starter-pack-profile-aware-prompts-and-lsp-feedback-loop.md)) added the SSL Starter Pack, profile-aware prompts, live `starlims-lsp` diagnostic injection with rule-code repair hints, and `ReviewView` repair handoffs. Auditing `DIAGNOSTIC_HINTS` against `starlims-lsp`'s 154 canonical rule codes revealed ~13 mismatched slugs (such as `missing_exitcase` instead of `prefer_exitcase` and `dot_member_access` instead of `dot_property_access`), and `starlims-lsp 0.33.1` did not yet implement standard LSP 3.16 `textDocument/codeAction`, `textDocument/documentHighlight`, or `textDocument/selectionRange`.

Because `starlims-lsp` owns every SSL language fact ([ADR 0003](0003-the-language-server-owns-ssl.md)), mechanical quick fixes, scope-aware symbol highlights, and AST-aware expand/shrink selection must live in `starlims-lsp` rather than being approximated in SSL Studio.

## Decision

1. **Add three standard LSP 3.16 features in `starlims-lsp`** (catalog entries `feature.code_actions`, `feature.document_highlight`, `feature.selection_range`):
   - `textDocument/codeAction` (`quickfix` + atomic non-overlapping `source.fixAll`), separating safe preferred mechanical fixes from explicit-intent fixes (`equals_vs_strict_equals`) and `@ssl-disable-next-line` suppressions.
   - `textDocument/documentHighlight` reusing scope- and role-aware reference resolution with `Read`/`Write` classification.
   - `textDocument/selectionRange` backed by `BuildSyntaxTree` and lexer tokens.
2. **Wire capability-gated providers in SSL Studio (`src/view/lsp/session.ts`):**
   - Register Monaco `CodeActionProvider`, `DocumentHighlightProvider`, and `SelectionRangeProvider` for `"ssl"`, gated on `codeActionProvider`, `documentHighlightProvider`, and `selectionRangeProvider` server capabilities so SSL Studio stays cleanly backward-compatible with pinned `starlims-lsp 0.33.1` and lights up automatically against `0.34.0+` or a local `STARLIMS_LSP` build.
   - Translate LSP 3.16 `DocumentHighlightKind` (`1/2/3`) to Monaco's `0/1/2` enum and flatten nested LSP `SelectionRange` chains into Monaco's flat innermost-to-outermost arrays.
   - Enforce read-only folder guards, strict single-document URI confinement (rejecting cross-file, external, `.git`, and scratch edits), atomic `WorkspaceEdit` validation (preferring `documentChanges` over `changes` and rejecting `disabled` actions, resource operations, and malformed/inverted ranges), `CancellationToken` checks, document version drift checks, and session capability/epoch resets across every edit-producing provider and command.
3. **Add Command Palette `SSL: Fix All Auto-Fixable Issues` and `ReviewView` zero-token Quick Fix:**
   - `ssl-fix-all` runs `source.fixAll` on the active SSL file as one undoable `applyText` edit (never saving automatically, [ADR 0002](0002-text-is-the-source-of-truth.md)).
   - Editable, unblocked SSL proposals in `ReviewView` probe `session.scratchFixAll` when the server advertises `source.fixAll` (suppressed on comment-only Tidy Step 5 via `disableQuickFix`) and offer a one-click **Quick Fix (N)** button that repairs mechanical SSL issues locally (0 LLM tokens, EOL-safe on CRLF files, undoable), refreshes caller-specific check badges (`No SSL errors` / Tidy / Plan checks) in place via `onRefreshChecks`, restores initial checks/notes on `Ctrl+Z` back to untouched, and forwards fresh checks/notes (without resurrecting cleared notes) if the user still clicks **Fix with Agent**.
4. **Sync `DIAGNOSTIC_HINTS` 1:1 with `starlims-lsp` rule codes:**
   - Replace all mismatched slugs in `src/shared/sslStarterPack.ts` with canonical slugs from `starlims-lsp/internal/providers/diagnostic_codes.go`, recognize `source: "ssl-lsp"` in `formatDiagnosticsForPrompt`, and keep `LSP_PIN` at `"0.33.1"` until the next `starlims-lsp` release binary is published.

## Consequences

- Mechanical SSL mistakes (`:if`, `AND`/`OR`/`NOT`, `:ENDFOR`, `oObj.Prop`, `<>`/`#`, `Email()`, `CreateUdObject("Email")`, same-file bare procedure calls, `DoProc` in `:CLASS`, unqualified class fields, missing `:EXITCASE;`) can be fixed in milliseconds via `Ctrl+.`, Command Palette, or `ReviewView` without spending LLM tokens.
- Zero SSL parsing or heuristic rewriting exists in SSL Studio; every edit comes from `starlims-lsp`.
- Older pinned `0.33.1` servers degrade gracefully with no errors or broken UI chrome.

## Amendments

What stands above is the decision as it was taken. This section says what has
changed since.

### 2026-12-16: the pin is 0.35.0, and Fix All makes 12 fixes

`LSP_PIN` moved from `0.33.1` to `0.35.0`, so code actions, document highlight
and selection range are on in every build. `0.34.0` was skipped: its Fix All
could change what a script does.

The server now puts a fix in `source.fixAll` only when the script still does
the same thing afterwards. Three of the fifteen do not meet that. They are
offered one at a time with `Ctrl+.`, are not preferred, and are in neither
**SSL: Fix All Auto-Fixable Issues** nor **Quick Fix (N)**:

- **`prefer_exitcase`:** adding `:EXITCASE;` ends a block that may be meant to
  run several matching branches.
- **`unqualified_field_read` and `unqualified_field_assignment`:** adding `Me:`
  moves the method from a local to the class's field. The fix takes every use
  in the method with it.

So the first consequence above no longer holds for unqualified class fields
and a missing `:EXITCASE;`: `ReviewView` and the Command Palette do not repair
them, and `Ctrl+.` does when asked. SSL Studio needed no change for this, since
it applies what the server sends. `test/lsp035Answers.test.ts` asks the pinned
server which twelve it makes and that these three are left alone.

A rename can now be refused with a reason, such as a name already in use.
The reason is shown as the app's other refusals are, in a notice that opens
"Cannot rename:" (`renameFailure`, `src/view/lsp/session.ts`).
