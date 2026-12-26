# ADR 0090: Enter places the code it takes down, and a jump ends a step of undo

**Status:** Accepted
**Date:** 2026-12-25
**Decided by:** the agent, on the findings of a working day in the app.

Changes one point of [ADR 0068](0068-enter-goes-in-after-a-line-that-opens-a-block.md):
"only an empty new line is moved". Adds to
[ADR 0069](0069-the-end-of-a-block-comes-back-out-as-it-is-typed.md). Under
[ADR 0003](0003-the-language-server-owns-ssl.md).

## Context

- `Enter` in front of `:ENDPROC;` left it a level in, under the body.
- An `:IF …;` typed in front of a line, then `Enter`: the line stayed level
  with the `:IF`.
- A line typed before `Ctrl+G`, and a word typed after it, were one step.
  One `Ctrl+Z` took both back, one of them out of sight. The outline,
  `Ctrl+P`, the find bar and the list of symbols did the same.
- `Enter` twice, then an arrow key and a save, left a line of one tab.

## Decision

- **Code that `Enter` takes down goes where it belongs.** It is level with
  the statement above it, one level in if that opens a block, and level with
  its block if it ends one or goes on with one.
- **Where nothing is known, it stays.** That is in the middle of a
  statement, under an empty line, and inside a comment.
- **An `:ENDIF;` typed in front of other code comes out at that `Enter`,**
  which is what leaves it alone on its line.
- **The words are still the language server's,** learned as ADR 0068 and
  ADR 0069 say. The app keeps no list.
- **Every move of the cursor ends the step of undo,** whatever moved it. A
  cursor that goes along with typing is no move.
- **Indentation the editor put on a line goes when the cursor leaves it,** if
  nothing was written there. Spaces someone typed stay. In a file that is
  saved the line waits for the next key, since a look at another line is no
  reason to call a file unsaved.

## Consequences

- The editor does not publish which lines it indented. One private name of
  its text model is read for that, and a test fails when the name is gone.
- A save with the cursor still on such a line writes it as it is: the cursor
  would otherwise jump to the start of the line under one's hands.
