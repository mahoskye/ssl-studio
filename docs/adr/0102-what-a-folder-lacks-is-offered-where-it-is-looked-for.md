# ADR 0102: What a folder lacks is offered where it is looked for

**Status:** Accepted
**Date:** 2026-12-27
**Decided by:** the user, who asked for the banner to be changed that kept
coming back for a folder: visual noise that developers would not appreciate.
What it became was decided by the agent.

Supersedes two points of
[ADR 0006](0006-a-project-has-settings-a-readme-and-an-agents-file.md): that a
folder that is not set up is offered it once per session, and that the files of
a project are listed and counted as missing in such a folder too. The precedent
is VS Code ([ADR 0032](0032-design-precedents-and-interaction-standards.md)).

## Context

- A folder without `project.toml` had a strip over all of the editors: a
  sentence, "Set up project" as the loudest button of the window, and "Not
  now". It took 42 pixels of height, and more where it wrapped.
- "Not now" was forgotten with every opening of a folder and every start of
  the app. Whoever keeps such a folder was asked for ever, while at work on
  something else.
- The same offer stood in the Docs panel, on the start page and in the command
  palette. With the Docs panel open the same button was on the screen twice.
- Right below that offer the Docs panel listed `README.md`, `AGENTS.md` and
  `project.toml` with a warning sign each, though none was there, and Health
  counted the same three as warnings.
- A folder that is marked read-only had a box in the colour of a warning in
  each of five panels, three lines of it, for as long as it was marked. The
  lock on the tab, the badge over the text, the window's title and the status
  bar say the same.
- VS Code has no strip for what a folder lacks. A folder without a repository
  is offered one in the Source Control view, and nowhere else. A read-only
  file has a lock on its tab, and no panel speaks of it.

## Decision

- **Nothing stands over the editors.** That place is for what is open. What a
  folder could have and has not is no reason to speak there.
- **It is offered where it is looked for.** Setting up a project is one quiet
  line in the Docs panel, where the project's files are listed, a line of the
  start page, and a command. A folder that cannot be written is not offered it.
- **A folder that is no project lacks nothing.** The files of a project that
  are not there are listed, and counted by Health, in a project only.
- **An offer in a panel is quiet:** a line with a link, not a filled button.
  The filled button is for what somebody has asked for.
- **A state that somebody chose is one line in a panel:** a lock and "Read-only
  folder". What is off there is the line's hint. A page of settings that cannot
  be changed keeps its sentence, which says what to do instead.
- **Nothing is remembered,** since nothing asks.

## Consequences

- Somebody who opens a folder with its files as they were left is not told that
  it could be set up. It works without, as it did before.
- What the set-up adds is said by the link's own hint, and file by file in the
  question before anything is written
  ([ADR 0009](0009-nothing-is-lost-or-destroyed-without-a-say.md)).
- A message that something is wrong, or needs an answer now, is a notice
  ([ADR 0075](0075-notifications-are-vs-codes.md)), not a strip.
