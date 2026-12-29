# ADR 0127: A replaced project folder starts the language server anew

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the agent, after trials with the pinned server (delegated by the
user's request to mend what the audit turns up).

## Context

- Another program can put another folder in the place of a project folder: a
  fresh clone, a backup that is put back, a switch of a worktree.
- The server was told of it as a folder that is deleted and created. It then
  forgot the scripts in it for good: in a project of 2,001 scripts a rename
  changed one file and said nothing of the callers in the others.
- Taking the folder out of the server's workspace and in again reads them, but
  there is no sign of when that is done, and a rename meanwhile leaves callers
  out.

## Decision

- **The language server is started anew**, once for all folders that were
  replaced together. A fresh start refuses a rename until it has read all.
- **A folder counts as replaced when it is another one on the disk, or when its
  watch ended by itself.** A new date never counts.
- **The backend tells of the folder, not of each file in it.** What the app knew
  of the files is read again as it is wanted.

## Consequences

- F2, F12 and the call graph are off for a moment after a folder was replaced,
  as at any start.
- An ordinary folder within a project folder that is swapped whole is not
  noticed as replaced. That stays open in `docs/qa/FINDINGS.md`.
