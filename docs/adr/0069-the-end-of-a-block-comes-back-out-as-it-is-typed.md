# ADR 0069: The end of a block comes back out as it is typed

**Status:** Accepted
**Date:** 2026-12-23
**Decided by:** the user, asked whether `:ENDIF;` and `:ELSE;` should also
move back out as they are finished. How the block is found is the agent's.

Adds to
[ADR 0068](0068-enter-goes-in-after-a-line-that-opens-a-block.md), which left
this to `Shift+Tab`. Under
[ADR 0003](0003-the-language-server-owns-ssl.md).

## Context

- With ADR 0068 the body of a block is a level in by itself, and so is the
  `:ENDIF` typed under it. Every block then took a `Shift+Tab`.

## Decision

- **The `;` that finishes the end of a block, or its next part, takes the line
  out to its block.** So for `:ENDIF;`, `:NEXT;` and `:ENDPROC;`, and for
  `:ELSE;`, `:CASE …;` and `:CATCH;`. It happens in the same moment, asks
  nothing, and touches no other line.
- **It goes level with the line its block begins on,** found by going up over
  the blocks that have ended. Where the lines between stand is not looked at.
- **Out and never in.** A line that is level already, or further out, stays.
- **Only a statement alone on its line is moved,** when nothing follows the
  `;`.
- **It is a step of its own to undo.** The line goes back in, and what was
  typed stays.
- **Which words these are is the language server's to say,** at its start as
  in ADR 0068: its formatter shows which come out, and its checks which begin a
  block that has to be ended. `:ERROR` and `:RESUME` begin none.
- **There is no setting for it,** as for ADR 0068.

## Consequences

- Kinds are not matched: an `:ENDIF;` under an open `:WHILE` goes level with
  the `:WHILE`, as the formatter has it. The server reports the mistake.
- A block of more than 5,000 lines is not looked through, and its end stays.
- A line that comes whole, from a paste or a snippet, is not moved.
- The questions at each start are now about 115, some 30 ms.
