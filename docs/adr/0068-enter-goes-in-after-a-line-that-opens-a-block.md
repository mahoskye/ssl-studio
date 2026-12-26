# ADR 0068: Enter goes one level in after a line that opens a block

**Status:** Accepted
**Date:** 2026-12-23
**Decided by:** the user, asked whether Enter should indent the next line
after `:IF …;` without running the formatter. How the app knows which lines
those are is the agent's.

"Only an empty new line is moved" superseded by
[ADR 0090](0090-enter-places-the-code-it-takes-down.md).

Adds to [ADR 0054](0054-formatting-and-indentation-are-opt-in.md),
whose defaults stay. Under
[ADR 0003](0003-the-language-server-owns-ssl.md).

## Context

- The formatter's indentation (ADR 0036) is off unless turned on: it asked
  the server at each Enter, and the line moved a moment later. Without it a
  new line kept the indentation above it, so every block took a `Tab`.
- The common way is a pattern of keywords in the editor's language
  configuration. That is an account of SSL of the app's own, which ADR 0003
  and ADR 0036 rule out.

## Decision

- **Enter after a statement that opens a block puts the new line one level
  in,** in the same moment. Nothing is asked, and no other line is touched.
- **The language server says which keywords those are,** once, when it has
  started. Each keyword it offers is put to its formatter with a line under
  it. If that line goes in, the keyword opens a block. No list is kept in the
  app.
- **After `:BEGINCASE;` the line stays level.** Only a `:CASE` and its like
  can follow, and they stand level with it. The server says this too: it
  reports a statement put there as an error.
- **Strings and comments are told from code by the editor's grammar,** as
  for the comment toggle (ADR 0035).
- **A level is one tab, or the file's number of spaces.** It is counted from
  the line the statement begins on, so a condition over several lines counts
  once.
- **Only an empty new line is moved.** Enter in the middle of a line takes
  code down with it, and where that belongs is left alone.
- **There is no setting for it.** "Indent as the formatter does" is as it
  was, and corrects the line when it is on.

## Consequences

- `:ENDIF;` and `:ELSE;` are not taken back out as they are typed. That was
  not asked for, and it would move a line already written: `Shift+Tab`, a
  format, or the setting does it.
- Until the server has first answered, a new line keeps the indentation
  above, as before. If it stops later, what it said still holds.
- About fifty short questions go to the server at each start: some 20 ms.
- SSL in a Markdown document is another editor and does not do this.
