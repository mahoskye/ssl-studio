# ADR 0076: The agent works in the open files

**Status:** Accepted; one point superseded by
[ADR 0081](0081-what-the-agent-changes-is-saved-as-it-is-made.md)
(an edit of the agent's is saved as it is made)
**Date:** 2026-12-24
**Decided by:** the user, who saw whole scripts fill the conversation where the
file should have been changed, and asked to reconsider the closed-off chat if
it held back what the agent can do in the application (2026-12-24).

Changes, for the chat, the "no tools" of
[ADR 0004](0004-opencode-through-its-service-api.md) and how changes are given back in
[ADR 0074](0074-the-agent-panel-holds-the-question-and-the-answer.md). Tidy,
plan builds, tests from a plan and Fix with Agent stay as they are: there the
app knows the place of each piece, and checks it before anybody sees it.

## Context

- The agent had no tools. It could only answer with text, so a change was code
  in the conversation, which the app then had to find a place for.
- opencode has tools of its own for files. They go by what is on disk. The text
  in the editor may be newer, and an edit on disk would come up as a conflict.
- VS Code's chat, Antigravity and T3 Code all let the agent change the file, and
  give the person the change to keep or undo.
- A trial with a local 35B model without reasoning: it read a script, changed
  it, was told by the language server that its comment was wrong, and put that
  right by itself.

## Decision

- **The app gives the agent tools of its own:** read, search, edit, create and
  check. They work on the text in the editors, unsaved edits included.
  opencode's own file tools are off in such a conversation.
- **An edit names a passage that stands in the file once,** and what takes its
  place. It is one step for undo, and nothing is saved until you save.
- **Each edit is answered with what the language server finds since,** so the
  agent mends what it broke before it is done.
- **You keep or undo.** The files the agent changed stand over the question box,
  with Keep and Undo for each and for all. The changed lines are marked in the
  editor. The file's name opens a comparison with how it was. This lasts
  through a reload.
- **Your own typing comes first.** A changed file gets its tab behind the one in
  front, and the keyboard stays where it is. Undo asks before it takes away
  anything you typed since, also between two edits. Stop refuses the calls
  still on their way.
- **The conversation says what was done,** a line for each step, and holds no
  code that went into a file.
- **What it may touch is what you could have attached:** files of the open
  project, no hidden or secret ones. Read-only folders are read-only for it too.
  An agent with the read-only profile gets no tool that changes anything.
- **The tools are served on this computer only,** with a password made at each
  start. They answer only while a question of yours is out.
- **A call belongs to the question that is out.** With two windows asking at the
  same time the app cannot tell whose it is, and refuses it.
- **A model without tools,** or an opencode that refuses them, answers with
  code as before, and Review change puts it in place.

## Consequences

- Undo of a file the agent made puts it in the recycle bin, which the browser
  host does not have.
- opencode calls the way in "experimental". Should it go, the chat falls back
  to answering with code, and Output says so.
- Edits are in the editor before you have agreed to them. That is how VS Code
  does it, and nothing is on disk until you save. A new file is on disk at once.
