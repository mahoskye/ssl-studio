# ADR 0098: The keyboard is never left on nothing

**Status:** Accepted
**Date:** 2026-12-26
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Extends [ADR 0034](0034-in-a-text-editor-sublime-texts-editing-keys-come-first.md).

## Context

- "Stop", "Push", "Undo" and the last row of a list go away with their work.
  The browser then has the keyboard on nothing, and the next key did nothing,
  or something else than was meant.
- `Escape` from "Add context" left the keyboard on its button. The next
  `Ctrl+Enter` sent a lone "/" to the agent.
- A new file came to the front, and what was typed went into the question box.
- With the find bar open, a document in front and the script in front again,
  the bar was open and out of sight. `Ctrl+F` did nothing, and the words to
  look for went into the script.

## Decision

- **What had the keyboard is remembered with where it stood.** When it is gone,
  the next key goes to what stands there now, or before it where nothing does.
  `Tab` goes there and no further, and `Shift+Tab` to the one before. `Enter`
  and the blank are taken for the old button: they press nothing and are typed
  nowhere.
- **A shortcut gives the keyboard to nothing,** and neither does any key once
  something else was clicked: words that are selected would be let go of.
- **A menu gives the keyboard back to where it was opened from,** and a menu of
  the question box to that box.
- **A new file has the keyboard.** The Explorer's key goes to the open file's
  row.
- **The find bar that is open is in sight** whenever its script is.
- **A key that means something else in the app is not shown beside a command of
  the editor.**
