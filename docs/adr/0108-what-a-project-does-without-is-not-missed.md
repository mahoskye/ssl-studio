# ADR 0108: What a project does without is not missed

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up, and to think of what is noise to a developer).

Extends [ADR 0102](0102-what-a-folder-lacks-is-offered-where-it-is-looked-for.md)
from a folder that is no project to a project that is kept in its own way.
Narrows what [ADR 0031](0031-manual-catalog-reconciliation.md) lets the app say
of a folder without a catalog.

## Context

- A project of 300 scripts had never had a catalog (`INDEX.md`). Health said
  that two of its folders had none, and Source control said "1 INDEX.md catalog
  out of sync" over the message of every commit.
- Its flow charts belong to no ticket, on purpose: they show how the whole
  works. "1 plan has no ticket linked" stood in Health for as long as it was
  open. A project whose specs name no ticket was told so once for each spec.
- "Doc readiness" stood in the colour of a warning over the commit message. It
  counted 7 to 15 notes. Most were papers of the past that name the script: a
  review, a decision, the protocol of an earlier release. None of them has to
  change when the script does, so nobody opened the list any more, and the one
  note that counted, a link that leads nowhere, was among them.

## Decision

- **A thing is missed where the project has it elsewhere.** A folder lacks a
  catalog when another folder has one. A chart, or a spec, lacks a ticket when
  another has one. Where none has, the project does without.
- **Only a paper that says what the script does is named beside a change of
  it:** its plan with the plan's document, its spec, the description of its
  table, and its ticket while that is open. One that merely names the script was
  written for its day. "Docs for this script" still lists them all.
- **It is one quiet line under the commit button,** not a box over the message:
  a commit does not wait for it. The message stays the first thing in the panel,
  as in VS Code.

## Consequences

- A project that would like catalogs and has none is not told so in Health. It
  gets them with "Set up project" or "Start folder catalogs".
- The first chart that is given a ticket makes the others count as without one.
  That is meant: from then on the project does link them.
