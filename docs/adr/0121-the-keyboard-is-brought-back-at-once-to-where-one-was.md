# ADR 0121: The keyboard is brought back at once, to where one was

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the agent, in the mending of the eleventh working day.

Extends [ADR 0098](0098-the-keyboard-is-never-left-on-nothing.md),
and changes three of its points.

## Context

- ADR 0098 brought the keyboard back at the next key. Until then it was on
  nothing: a screen reader said nothing, and the first shortcut was lost.
- Each place where that was not good enough got a mend of its own: in the
  agent, in Blocks, in source control, for notices, for filters, for the parts
  of the window. A test that presses everything the window shows, once by the
  mouse and once by a key, still found 21 places where the keyboard was lost,
  or where a key pressed a second thing.

## Decision

**One rule, in one place** (`src/view/keyboardHome.ts`). When what had the
keyboard is gone, greyed out or out of sight, or the app takes the keyboard
from it and gives it to nothing, and nobody has taken it:

- **It is brought back at once,** as soon as what the app does in that moment is
  done. What the app gives the keyboard to on purpose goes first. A key that
  comes sooner still finds it brought back.
- **The part of the window still stands:** the keyboard goes to the same thing,
  where that was only drawn anew or is there still. Else it goes to the place
  that the part names for itself, such as the question box or the cards. Else it
  goes to what stands next to the place, as in ADR 0098. What was next is told
  by what stood around the place before, and not by a number: a file that is
  staged goes to a group above, and all others move down. From a row it goes to
  a row, and to a heading only where the list has no other.
- **The part of the window is gone,** such as a notice, a dialog, a form or a
  panel: the keyboard goes to where it was before it went in there. Where that
  is gone as well, it goes to another row of the same list, or further back the
  way one came, and in the end to the editor in front. Whoever was in the middle
  of the window, which is drawn anew with each thing that comes to the front,
  comes back to what is in front there now, and not to where one was before
  that. A notice and the bars of the window are passed over: a button there
  opens things, and nobody works on it.
- **It never comes to a button that throws something away.** Those are known by
  their graphic (the cross, the bin, the arrow back) or by being red, and not
  by their words. It comes to a list to choose from only where that is named as
  the place. A question that throws something away opens on "Cancel".
- **A press beside everything is no loss,** and neither are words that were
  selected, or Tab at the end of the page. That holds as long as what was left
  is there: what the press or Tab itself puts away gives the keyboard back.
- **Nothing is scrolled, and no frame is drawn after a press of the mouse.**

**Enter and the blank are for what they were pressed on:**

- **Held down,** a key does nothing once something else has the keyboard. That
  is so for each thing that is pressed: a row that opens a file, a tab, a
  procedure in the call graph. Each key is held for itself: in fast typing the
  blank is let go of after Enter went down, and Enter goes on.
- **Pressed a second time,** the key does nothing once, wherever the keyboard
  was led from the thing that was pressed. It does not matter whether that is
  gone, greyed out or still there: a folder in the path of the folder browser
  leads into the box, where Enter takes the folder, and a table's tab leads
  into its first cell, where the blank writes over it. With Ctrl, Cmd or Alt it
  is another command and goes through, such as Ctrl+Enter in the message of a
  commit.
- **What was opened since** takes the key at once: a dialog, a menu, or a box in
  its row. So does a script, as a new line, unless the keyboard was brought
  there by the rule. A thing that was only drawn anew where it stood is the same
  one.
- **Enter in a box goes on** in the same part of the window, as from cell to
  cell in a table. Where it leads out of that part, or closes the list or the
  question that the box is in, it counts as any other press: the button that
  opened the list does not open it again.
- **One second** after the keyboard came there, the key counts. That covers a
  slip and what was on its way. Whoever has seen for so long what has the
  keyboard means that.
- **After the mouse** nothing is held back: the first key is for what has the
  keyboard then.
- **A pair of steps,** such as "Older" and "Newer", gives the keyboard to the
  other one at its end. One press too many does nothing there, and only the
  next one goes back.
- **As long as a button is at its work,** each press is one for it. The work is
  what the app's process was asked for since the press.
- **After the last file was closed by a key** the same holds. The second press
  does not open "Go to file", which stands there then. The third does.

**Which goes first.** A key that is lost though it was meant is as grave as a key
too many, and right after the first press the two look the same. What the key
would do where the keyboard is now decides:

- **Enter only opens** a row of a list or a cell of a table. There the key that
  was meant goes first, however soon it comes: "Go to file", a few letters,
  Enter, and the next Enter opens the first cell. One too many has opened
  something that is seen, and nothing is changed. This holds where one was led
  on purpose, and for the row that one came from into its menu or into a dialog.
  A row that only took the place of one that is gone is nothing that one went
  to: the key is held back there.
- **Everywhere else the key too many goes first,** and is held back for up to a
  second. Nobody can tell what a button does: it may push, send or delete, and
  that is not taken back. In a chart Enter adds a step, a row of the Palette is
  written into the document, and the blank writes over a cell. What is lost for
  that is one press, which is seen at once, and the next one counts. So a button
  whose dialog was closed by Enter opens it again with the second press, or
  after a second.
- **In a box one writes on.** After Enter in the list of commands a blank is
  the first letter of what is typed next, and never held back in a box. Neither
  is Enter in a text of several lines that one was writing before, such as the
  message of a commit: it begins a new line. Where Enter sends what is in the
  box, as in the question for the agent, or does something with it, it is held
  back as on a button. A question that is sent half written cannot be taken
  back, and may cost money. Such a box has `enterkeyhint="send"`.
- **Any other key in between, and the mouse,** end the holding back: a folder,
  Down and the next folder, or two check boxes with Tab between them, lose
  nothing.

**A part names its place** with `data-keyboard-home`: empty on what takes the
keyboard, or with a selector for something in the same part of the window. What
goes away with its own press can carry it too, such as the button that folds
the shapes of a chart, or the agent's model name that makes place for the list.
`data-steps` marks the two buttons of a pair such as "Older" and "Newer", and
`data-clears-filter` what takes a filter away.

What changes in ADR 0098:

| Point there | Now |
| --- | --- |
| At the next key | At once |
| Shortcuts | They find the keyboard brought back, and Ctrl+Z reaches the text |
| Tab goes no further | Only when it comes before the keyboard is back; else it goes on from there |

Its other points stay as they are.

## Consequences

- The mends for "Stop", "Push", the cards in Blocks, the agent's changed files,
  notices, the panel below, the sides, the menu bar, the ticket's pin and the
  results of a search are gone.
- Enter and Escape in the words of a shape lead to the chart, where Ctrl+Z takes
  the change back. Enter in a number of the settings stays in its box.
- A panel that is put away gives the keyboard back to where it was before. That
  may be another panel, where it was always the editor until now.
- A new part of the window needs nothing. It names a place only where what
  stands next is not good enough. A new surface that is gone into and left as a
  whole, and is no panel, dialog, menu or form, says so with `data-surface`.
- What gives the keyboard away on purpose stays where it is: a tab that is
  pressed or closed leads into the file, a new procedure in Blocks to its card,
  and "Stage change" to the text, where the next change is.
- In a table and in a chart the thing that one is at can move under the
  keyboard. A table takes the chosen cell, the ticks, what is cut and what a
  menu was opened on along with their rows when somebody else writes the file,
  and when that is undone. A chart keeps the keys that come before it is drawn
  anew, and does them once it knows where its steps are.
- What is typed between Enter in "Go to file" and the file standing there still
  goes into the file that one was in, as in VS Code.
- `test/running.keyboard-*.test.ts` press everything that the parts of the
  window show, by the mouse and by a key, and Enter in every box. They fail
  where the keyboard is on nothing, not on the row next to one that went, or on
  a button that throws something away, and where a key held down or pressed once
  more does a second thing, more than one press is lost, or Enter is lost on a
  row that one was led to. A button that throws something away is told there by
  its words, so that a graphic that the rule does not know is found. Each part
  says how many things are to be pressed in it at the least, so that a part that
  was empty, or not open, does not pass.
