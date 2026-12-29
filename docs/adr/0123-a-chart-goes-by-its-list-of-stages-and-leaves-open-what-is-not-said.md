# ADR 0123: A chart goes by its list of stages, and leaves open what nobody has said

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the agent, in the mending of the twelfth working day.

Extends ADR 0005 (plans) and ADR 0032 (Excalidraw and Miro for charts).

## Context

- Where two stages lead into each other, as "Line by line" into "The echo" and
  back, the layout chose which of them stands first. It took the one with the
  most ways out. The only way into the chart then ran past it, up and round.
- "Branch" at a question led the new step to the first end of the chart. With
  two ends that was a guess, and a wrong one was called "Clean".
- A way out without a word was a place that did not take one. What was typed
  there were the keys of the chart.

## Decision

- **Stages in a loop stand in the order of `groups`.** That is the order of the
  regions in the code. The ways that run against it are drawn as ways back. A
  chart whose stages close no loop is laid out as before.
- **A chart that was arranged by hand stays as it is.** What was moved is kept as
  its distance from the place that the layout gave it, so the layout under it
  may not change. Which layout that is stands in the plan as `stagesInOrder`,
  and only where it does not show by itself: `true` in an ordered chart once a
  step is moved, and `false` in a chart of the other layout once its last step is
  put back or deleted. "Auto-layout" alone brings the order into such a chart,
  and takes the moves and the mark away.
- **A new way out ends open.** The check says so at once. Where the question's
  other ways tell where the paths meet again, that step is offered: in the bar
  of the open step, in its menu, and with C and Enter. It is never taken by
  itself. It is a step that every path of the other ways goes through before it
  ends. One that some paths go past is not offered. One end that all other ways
  come to counts as such a place. An end that a way goes straight to, of several,
  does not.
- **A way out of a question asks for its word until it has one.** No word and
  "option 3" both ask. One click on the place opens the box. So does any letter
  while its arrow is chosen, E and R too, and the arrow keys go on to the next
  way out from there.
- **Each new way out of a question opens the box for its word,** after that of
  its step where it has a new one, and also where it was given "yes" or "no".
  That word is chosen in the box, and Enter keeps it. So it need not be known
  beforehand whether the next words go into a box.
- **Nothing lies over the chart while a step is connected.** The line that says
  what to do stands in the bar above it. It names the step that Enter leads to,
  and that step is lit.
- **The bar of a step that nothing comes after hides no other step.** It stands
  under the step or beside it where it would lie on the question over it.

## Consequences

- Measured on 200 random charts, each drawn down the page and along it, before
  and after: drawings with stages out of order went from 146 to none, crossings
  from 1,304 to 935, and the length of all ways fell by a fifth. No step lies on
  another, and no way runs through a step, in either. The drawings of the 25
  charts without a loop of stages are the same as before. In 47 drawings there
  are more crossings than before, in 167 fewer.
- A list that runs against the flow is drawn against the flow. On 60 such charts
  crossings went from 122 to 160, and the ways grew by 18%. The order can be
  changed in the source of the plan.
- ELK ends with an error for some charts that are drawn along the page, as for
  two ways into one stage. Those are laid out once more without pulling the rows
  together, for plans and for the call graph (`src/view/elk.ts`).
- A new branch needs one more press where the first end was right, and one more
  Enter where "no" is the word.
- R puts a bent arrow back only when its way has a word. Until then the button in
  its bar does.
