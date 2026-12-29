# ADR 0124: Documents and tickets come in as the project has them

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the agent, in the mending of the twelfth working day
(delegated by the user's request to mend what the day turns up; Obsidian is
the measure for Markdown, and GitHub and VS Code for what others see of it).

Extends [ADR 0086](0086-an-import-remembers-what-the-export-said.md) (an
import remembers what the export said last).

## Context

- A Word file was to go to the handbook, where the project has its twelve
  pages. The import offered folders of the app's own making, which this
  project does not have, and not that one.
- Its picture went to `docs/attachments` as `![[picture.png]]`, in a project of
  plain Markdown links. Nobody outside the app saw it.
- A formula made in Word was left out without a word.
- Each paragraph that is wrapped in the file was torn at every line's end in
  Read. The app's own HTML and Word exports, GitHub and VS Code let it flow.
- Of 13 tickets that a newer export was said to differ from, the export had
  changed two. The other eleven had only been closed here.

## Decision

- **A document is offered the folders that hold the project's pages,** the one
  used last first and then the fullest. Beside the original stays on top where
  that is in the project. The app's own folders are offered only where they
  are there. "Another folder…" is always the last.
- **Its pictures are linked as the pages link theirs.** Where no page has a
  link by name (`[[…]]`), it is a plain link, and the picture goes to the
  folder that the pages beside it use, or else to the one most pages use, or
  else to `images` beside the page. Where there are links by name, it stays
  with the attachments and is embedded by its name. A folder named in the
  settings goes before both. The notice says where the pictures went. In a
  large project some dozen pages with a picture are asked, from all over it:
  to read the links of every page took the import seconds.
- **A formula of Word becomes `$…$`, or `$$…$$` where it stands alone,** if the
  app can draw all of it. If not, the whole formula comes in as plain text, and
  the notice names it and what could not be drawn. Half a formula would be a
  wrong one. The same holds in the title of a callout. In code a formula is its
  plain text, and is named too.
- **In Read the lines of a paragraph flow together.** Two blanks or a backslash
  at the end of a line still end it, and so does `<br>`. A picture or a formula
  on a line of its own keeps that line. Live shows the lines as they are
  written, since there they are edited. What the agent answers is not touched.
- **Find in Read looks for what is seen there.** A blank that is typed is also
  found at the end of a wrapped line. A regular expression is taken as it is
  written, and in Live a line's end is one.
- **The line at the top stays at the top** when Live and Read are changed for
  one another, since the page is not equally long in both.
- **A newer export lists only what the export has changed.** Tickets changed
  only here are counted in one quiet line below the list. One changed on both
  sides says both. Those whose text has changed come before those of which only
  fields have.
- **A part that an export does not hold keeps what an earlier one said of it,**
  so that an export with fewer columns does not make the app forget. A column
  that is there and empty does say something: that there is none now.
- **A ticket that is made anew begins anew.** What an earlier export said of
  one that was thrown away here is not remembered of the new one, which holds
  only what this export has.
- **A new description is told also where the ticket has no "What is asked".**
  It is offered under a new heading of that name, beside the words that are
  there. It was passed over without a word, and then taken for known.

## Consequences

- Obsidian breaks a paragraph at each line's end unless "Strict line breaks" is
  on. Here it is as with that setting on. There is no setting for it.
- Lines that somebody put under each other without ending them, such as the
  head of these records, flow together in Read, as they do on GitHub.
- A project with one link by name in any of its pages counts as one that links
  so. Tickets do not count, since the app writes such links there itself.
- A ticket that was taken in before the app remembered it is compared whole
  once, as before.
- A picture pasted into a page still goes to the attachments.
- A formula that has a change in it which nobody has accepted comes in as
  plain text.
- A blank that is typed in Find in Read is also found between a heading and the
  line right below it.
