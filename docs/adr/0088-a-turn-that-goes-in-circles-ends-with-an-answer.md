# ADR 0088: A turn that goes in circles ends with an answer

**Status:** Accepted
**Date:** 2026-12-25
**Decided by:** a third working day with the agent, under the user's order to
mend what such a day finds.

Changes when a turn is ended in
[ADR 0082](0082-what-the-agent-did-folds-what-it-said-stands.md), and adds to
its folding and to [ADR 0076](0076-the-agent-works-in-the-open-files.md).

## Context

- On three working days 9 of 24 turns did what was asked and then went on
  asking: 30 to 309 looks after their last change, up to twelve minutes. The
  person was left with "Stopped before it was done" and no word of what was made,
  or stopped it by hand.
- Being told "you asked this before" together with the answer did not end it. The
  same text again gave it something to go on with.
- In the 15 others no more than 15 looks came after the last change. In none of
  the 24 did a stretch that led to another change have the same call more than
  three times, and the longest had 63 looks.
- Tests were written with numbers "worked out from the data", which nobody
  had worked out: the agent can read and search, and cannot run anything.

## Decision

- **The second time the same is asked,** the answer comes with a word on it. The third
  time there is no answer any more, only the word.
- **At the fourth, at five repeats, or at 80 looks after a change** nothing is looked
  up any more: each call is answered with "answer the user now". A change is
  still made, and starts the count anew. Before the first change there is more room:
  the fifth, or twelve repeats, and no limit on looks.
- **When it goes on all the same** its turn is ended, and it is asked once, in the same
  conversation and with no tool that answers, what it changed, what is open and
  what nobody has checked. That is the answer. Only when it says nothing does the
  panel say "Stopped by the app", and why.
- **It is told that it cannot run anything,** that a number it has not been given or
  read is not written as known, and to end with what the person still has to run.
- **More than three files changed** in one stretch are one line, as what it looked at is.
- **Staging or committing a file keeps the agent's change in it,** as in VS Code. Staged in
  part does not. Git's own text decides, so a commit made while the app was closed counts too.
- **An answer that comes while the panel is covered** is marked on the panel's button.

## Consequences

- Tried on the calls of the 24 turns, the limits end none before its last change, and
  all nine that went in circles. They are of one model: another may need others.
- The closing words are one more request, of the length of the conversation.
- An agent told what it cannot do may still write a made-up number. A person
  runs the tests.
