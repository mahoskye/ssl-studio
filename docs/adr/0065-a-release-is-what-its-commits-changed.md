# ADR 0065: A release holds what its commits changed

**Status:** Accepted
**Date:** 2026-12-22
**Decided by:** the user asked that everything needed for a turnover can be
documented where the work is done (2026-12-22). The rules are the agents',
from the same audit as [ADR 0064](0064-the-keyboard-stays-where-the-work-is.md);
the user went through them on 2026-12-23. That a release warns of what it calls
and adds nothing, and that the warning is kept in more places than a notice, is
the user's.

Adds to
[ADR 0017](0017-documents-link-to-each-other-and-the-links-are-kept-true.md)
(what a document links to) and
[ADR 0030](0030-ticket-bundle-folders-and-selective-docs-visibility.md).

## Context

- A release was put together from the code that documents mention. In the
  audit it left out a script that seven tickets were built on, and listed
  tests, data and callers to be imported: 17 lines for five scripts.
- Five of seven finished tickets said BLOCKED, because rows of a registry
  were not yet `verified`, which happens after the turnover.

## Decision

- **What a ticket changed is the files in the commits that name it,** and
  the code that the ticket, its plan or its specification links to. A link
  with no commit is marked as such.
- **A key matches whole.** `RGT-10` is not found in `RGT-101`. It is found in a
  branch that goes on in words, such as `RGT-10-expiry-check`.
- **A merge that names a ticket counts,** with what it brought against its
  first parent. What its own commits already brought is not listed twice. A
  merge *into* a branch named after the ticket brings the ticket nothing.
- **A file renamed later is listed by the name it has now,** with "was" and the
  old one, also when the commit that moved it names no ticket. One that is
  gone is named in a warning.
- **Files that are not committed are a warning,** with their names, those in the
  application's own folder aside. They are not part of the release.
- **Nothing is added that no ticket changed:** not what a changed script
  calls, and not what only reads a setting. The document says so.
- **What it calls and does not hold is a warning,** with the names and who
  calls them: a script in the folder that no ticket changed, and a name that
  is not in the folder at all. Both have to be on the target already. The calls
  come from `starlims-lsp`. When it does not say, as while it still reads the
  files, the document says that this was not looked at. A procedure or method
  that is not found is a mistake in the script, and Problems has it.
- **A warning is kept where it can be read again.** It stands in the document,
  and Output keeps it. Health shows it for every release that is not all done,
  for as long as it is so, with the files that are not committed. Problems
  stays for code.
- **What is not known is said.** A ticket with no commit and no link is
  named as "not known from the commits or the links". One whose commits
  changed documents only is named as that. Without a Git repository only the
  links count, and that is said too.
- **Tests and data are not imported with the code.** Tests are listed to be
  run. A SQL file is applied unless it only adds or only reads rows. One of
  which that is not plain is applied: a step too many is seen, one that is
  left out is not. The others are named beside the steps.
- **A changed file of a kind without a list is named,** such as a
  `web.config`. It does not make a ticket one of documents only.
- **A link to what the release takes out or renames** adds nothing to import:
  the file is listed as taken out, or by its name of now.
- **Every folder of a workspace is asked.** Paths in a further folder begin
  with its name. One without a Git repository is named.
- **The rollback section is what the turnover ticket says** under its
  heading for it: one that says "rollback" or "back out" first, then a looser
  one such as "The way back". The title of the ticket is not that heading,
  unless it begins with it.
- **Readiness looks at what can be done before the turnover.** Marking a
  row `verified` or `migrated` is on a list of what comes after. A ticket
  that still needs something is NOT READY, and nothing says BLOCKED.
- **"Ready" does not stand beside "not known".** A ticket with nothing open of
  which no change is known says NOTHING OPEN, with a note. It does not hold a
  release up: a turnover ticket rightly has no code.

## Consequences

- A release depends on commits that name their ticket. The commit box
  offers the key of the ticket in hand.
- What the target already has is not known here. The warning names what to look
  for there, and says nothing of whether it is there.
- A call whose name is put together while the script runs is not seen.
- The order of the import lines is by path, not by who calls whom.
- The CSV of a release has rows only, so its notes are in the other forms.
- The mark in the Document panel and the closeout question do not carry the
  "not known" note.
