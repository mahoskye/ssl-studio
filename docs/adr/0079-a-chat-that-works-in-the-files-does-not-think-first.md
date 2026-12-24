# ADR 0079: A chat that works in the files does not think first

**Status:** Draft
**Date:** 2026-12-24
**Decided by:** proposed after the first working days
([ADR 0077](0077-a-working-day-is-worked-on-standing-projects-and-judged-by-running-it.md)).

Adds to [ADR 0073](0073-a-model-is-told-what-it-has-room-for.md),
which asks for checked work without reasoning.

## Context

- On the first working days turns of the agent thought for 5 to 13 minutes, and
  the person saw "Thinking…" and a clock. The longest of them prove nothing about
  thinking: they had gone out without the file tools, which is mended apart from this.
- So both were tried on the mended application: the first ticket of each project,
  once at `low` and once without reasoning, side by side, seven minutes at most.
- Without reasoning there was a file in three of three. At `low` there was one in
  three. The other two were stopped after 17,000 and 20,000 characters of thought.
- What the judge found to hold was no better at `low`: 0, 0 and 3 checks, against 2, 0
  and 3 without.
- The app gives this chat something beside thinking: it can look SSL up (ADR 0078),
  make the file, and be told by the language server what is wrong.

## Decision

- **Where the chat works in the files and the person has chosen no level, it is
  asked without reasoning,** at the least level the model has.
- **A level the person has chosen holds,** in the box and in the settings.
- A chat that only answers goes as before.

## Consequences

- There is a file in the editor within minutes, with its mistakes, and they are
  mended there, in sight. It is a draft: most of what the tickets ask did not hold.
- Without reasoning it dawdles in another way. About one call in six was one it had
  made before, and it checked a clean file again and again.
- A model that plans well by thinking has to be told to. The level is beside the
  model's name.
- It is one model, three tickets and one run of each: a direction, not a measure.
  Another model is tried with the same trial (`tools/workday/trial.ts`) before this
  is kept for it.
