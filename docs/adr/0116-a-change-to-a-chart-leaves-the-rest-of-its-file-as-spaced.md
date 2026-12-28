# ADR 0116: A change to a chart leaves the rest of its file as it was spaced

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Applies [ADR 0002](0002-text-is-the-source-of-truth.md) ("Never reprint a whole
file from a tree") to flow charts.

## Context

- A chart is a `.plan.json` file. Every change in the chart wrote the whole file
  in the app's own spacing. For a file the app had written before, that is one
  changed line. For one that another program or a hand had written, git showed
  every step as changed, and a review could not see which one was.

## Decision

- **What a change leaves alone keeps its text:** each value that says the same
  before and after stays as it is written, and so do the blanks and line breaks
  between them (`src/shared/jsonKeep.ts`).
- **What is new is spaced as its neighbours are.**
- The result is read again and compared with what it is to say. Where the two
  differ, or the old text cannot be read, the file is written whole as before.

## Consequences

- A chart keeps the look its file came with. There is no command to space it
  afresh; "Format document" does that for any JSON.
- Only charts are written this way. Settings files have their own rules.
