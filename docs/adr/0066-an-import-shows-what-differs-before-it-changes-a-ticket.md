# ADR 0066: An import shows what differs before it changes a ticket

**Status:** Accepted; one point proposed to be superseded by
[ADR 0080](0080-an-import-compares-what-done-looks-like.md), and "no hidden
state" superseded by [ADR 0086](0086-an-import-remembers-what-the-export-said.md)
**Date:** 2026-12-22
**Decided by:** the agents, from the same audit as
[ADR 0064](0064-the-keyboard-stays-where-the-work-is.md); the user went
through it on 2026-12-23, and made the names in comments a setting.

Supersedes one point of
[ADR 0014](0014-tickets-come-in-from-an-export.md): that a ticket already
here has its state, title and kind brought up to date without being asked.
Adds the comments. People are left out unless the setting below is on.

## Context

- A second export changed the state of tickets without showing it, and did
  not say that a description had changed, or that there were comments. In
  the audit the changed description held the new requirement.

## Decision

- **A new ticket is written as before,** after one question.
- **A ticket already here is not changed until its difference was shown and
  taken.** The tickets that differ are named in a list, with what differs.
  Choosing one opens the review, with Take and Keep mine. Several that
  differ only in fields can be taken at once, since the list shows the whole
  of that difference.
- **Only what the export holds is compared:** its fields, the description
  under its heading, and its comments. Notes, checklists and sections
  written here stay as they are.
- **Comments come in under "Comments in the ticket system",** each with its
  time and its text, without its author. Jira writes `date;author;text` in
  one cell and `author` in its JSON: the name is dropped in both. **With the
  setting "Names in imported comments" on, the name stands after the time.** It
  is off by default, since a file under Git keeps a name for good. A comment is
  the same one with its name and without, so turning the setting on or off
  brings nothing in twice, and adds no name to what is here. A cell not
  of that form, or that does not begin with a day, is left out and not
  guessed at.
- **What comes in cannot hide what is written below it.** A code fence or
  an HTML comment that a description leaves open is closed, and a line in its HTML that looks like a
  heading does not end the section.
- **A comment comes once.** It is looked for only in that section, whole
  against whole: by its words and its time, then by its time alone, since
  its words may have been changed here. A short comment such as "Yes" is
  new although the word stands elsewhere in the ticket.
- **No hidden state.** A ticket file holds nothing about the import.

## Consequences

- A difference that was kept is shown again at the next import: nothing
  remembers the answer. That is the price of having no hidden state.
- A comment moved out of its section comes in again, and one that was
  changed in the ticket system after it came in does not.
- A name that a comment mentions in its text stays there.
