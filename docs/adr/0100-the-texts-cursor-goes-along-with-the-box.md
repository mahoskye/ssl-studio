# ADR 0100: The text's cursor goes along with the box that is written in

**Status:** Accepted
**Date:** 2026-12-26
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Extends [ADR 0098](0098-the-keyboard-is-never-left-on-nothing.md).

## Context

- In the live view a table's cell and a callout are written in through a box of
  their own. The text's own cursor stayed where it was before.
- What asks for the text's cursor answered for that other place: the Source
  view opened there, and so did a tab that was shown again.
- CodeMirror takes a block out of the page when it is scrolled out of sight,
  unless the cursor is in it. The open box was lost with it. A first mend kept
  the box aside by hand. It wrote over the paragraphs after a long callout.
- "Fold all" left the cursor inside what it folded. The next letters went,
  back to front, behind the last paragraph of another section.

## Decision

- **The text's cursor is where the caret of the box is,** and goes along with
  every letter and every arrow. CodeMirror then keeps the block in the page by
  itself, and nothing is kept aside. A match of the find bar stays chosen.
- **A drawn block says where a place in it stands on the page.** CodeMirror took
  the whole of it for one place, and undo in a long table showed its end.
- **A box writes only over the text it was opened for.** Where something else
  stands by now, it writes nothing and says so.
- **When the text gets the keyboard with its cursor in a table or a callout,**
  the box there opens. Letters go nowhere out of sight.
- **A change from elsewhere leaves the caret at its word.** A row, a column or
  a block that is gone closes the box, and what is typed next stands in its
  place.
- **What is folded has the cursor at the end of its heading.** A fold arrow
  takes nobody's keyboard.
- **Words beside a table or a callout are a paragraph of their own,** with an
  empty line on the side of the block and one before the paragraph that
  follows. Markdown takes them for a row, for more of the callout, or for more
  of that paragraph. It is the same whether they are typed, pasted, dropped,
  composed or put there by a command. A bar or a quote's mark that is typed
  goes on with the block by hand, which is text until the cursor leaves it.
- **`Escape` and the arrow down go to the line under the block.** Where the
  document ends with it, or a block of code begins there, the cursor stands
  right behind the block. No line is written until there is a word for it.
- **Beside a block nothing is taken from it.** `Backspace`, `Tab` and the
  arrows go into its box. They changed its last row out of sight.
- **An undo puts the keyboard to what it changed,** into another cell or from
  the text into the box too. A row that it takes away leaves the cell beside
  it.
- **What is chosen in the text takes a table or a callout whole, or not at
  all,** and one that is chosen looks it. With the cursor in a cell, Shift and
  a click into the text would take half of the table unseen.
- **With several cursors a block that holds one of them is text** until the
  cursor leaves it, as with its "Raw" button. Drawn, it does not show what is
  chosen in it, and one types into places out of sight. Cursors that are added
  above or below, and lines that are moved, go past a drawn block.
- **In the list of a code block's languages nothing is marked** until an arrow
  goes into it. `Enter` starts the next line, and `Tab` takes the first word.

## Consequences

- A letter in a cell is one change of the page, with the cursor in it. In a
  document of 4,000 lines with 200 tables it takes 65 ms, and took 59 ms.
- A block that is written in here stays the one it is, however little it says.
  After a change from elsewhere it is known again by its words and its place.
  One whose words are mostly others, in another place, counts as gone.
