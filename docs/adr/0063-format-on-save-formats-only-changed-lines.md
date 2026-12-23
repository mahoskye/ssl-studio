# ADR 0063: Format on save formats only modified lines

**Status:** Accepted
**Date:** 2026-12-22
**Decided by:** the user: format modified lines on save should only format
lines that were modified since the last save.
**Supersedes in part:**
[ADR 0037](0037-a-save-formats-its-lines-as-a-format-of-the-document-would.md)
(widening changed lines to their enclosing procedure before taking them from
the formatted document).

## Context

- Before ADR 0037, format on save called `textDocument/rangeFormatting`, which
  lost enclosing block indentation on a lone line and therefore widened each
  changed range to its enclosing procedure (`widenToProcedures`).
- ADR 0037 switched format on save to format the whole document and slice out
  the target lines (`formatRangesAsDocument`, `formattedParts`), which already
  preserves exact block indentation and built-in function casing on any single
  line — yet kept `widenToProcedures`.
- As a result, editing one line inside a legacy procedure rewrote every
  untouched line of that procedure on `Ctrl+S`, contradicting Settings
  (`"Only the lines changed since the last save"`) and Task `save`
  (`docs/qa/README.md`).

## Decision

- Pass the unwidened `changedRanges` directly to `formatRangesAsDocument` (and
  the large-file `formatRanges` fallback) in `formatChanged()`
  (`src/view/state.ts`).
- Remove `widenToProcedures` and the extra `textDocument/documentSymbol` round
  trip on save.

## Consequences

- Saving with `Format modified lines on save` enabled formats only the lines
  modified since the last save (plus any formatter-inserted blank line directly
  adjacent to them), leaving untouched lines in the same procedure intact.
- Saves avoid an unnecessary `documentSymbol` request before formatting.
