# ADR 0083: Where the panels stand is one person's

**Status:** Accepted
**Date:** 2026-12-25
**Decided by:** the agent, in a working day (delegated by the user's request to
mend what the day turns up).

Changes one point of [ADR 0020](0020-the-shell-does-what-vs-code-does-and-stays-its-own.md): where the layout
is kept.

## Context

- Which panels are open and how wide they are was written to
  `.ssl-studio/settings.json` in the project, and so went into its
  repository. Each opened panel was a change to commit, and two people
  overwrote each other's.

## Decision

- **The layout is kept on this computer,** for each project apart, and is no
  setting. The project's `settings.json` holds only what somebody chose in
  Settings.

## Consequences

- A project opened on another computer starts with the usual layout.
- A layout in a project's `settings.json` is not read. The line can be deleted
  ([ADR 0060](0060-only-current-versions-are-supported.md)).
- A read-only project keeps its layout like any other. It needed a way of its
  own before.
