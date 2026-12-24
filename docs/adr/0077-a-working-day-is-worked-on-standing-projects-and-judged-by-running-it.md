# ADR 0077: A working day is worked on standing projects, and judged by running it

**Status:** Draft
**Date:** 2026-12-24
**Decided by:** the user asked for at least three projects for "work a day in it"
audits and for the process to be made formal, with different models as developers
and one agent in the application, and an adversarial review (2026-12-24). How is
drafted here from the work.

Adds to [ADR 0061](0061-checking-starts-from-everyday-tasks.md).

## Context

- The audit "from ticket to turnover" invents its project each time, because one that
  was walked before shows the auditor the way. Two such audits cannot be compared.
- Its evidence is what the auditor writes down. An auditor that is a model writes a
  smooth story, and nothing said whether the code worked.
- The preview pane is one, belongs to the user, and draws slowly when it is hidden.

## Decision

- **Three projects stand in `tools/workday/`:** papers, what happens on the way, checks,
  and a reference that shows the checks can be passed. The other audit keeps inventing.
- **Whoever works a day has never seen the project.** It is a fresh agent each time, and
  its transcript is searched for a look at the checks, the record or the source.
- **The process is a skill, the means a tool.** Roles are texts that come with the skill
  and not agents of their own, since the model changes from day to day.
- **Every day has a browser, a home folder and a database of its own.** The browser is
  driven with real keys and a real mouse, and records what happened.
- **The model is reached through a relay** that knows the credentials, lets one model
  through, and keeps what was asked and answered. The application never holds a key.
- **What was built is judged by running it.** A check counts when a fault put into the
  reference makes it fail, as a test does.
- **A sceptic goes over the findings** before they are reported.

## Consequences

- A project that is worked often may be known to a model one day. Then it is replaced.
- The reference solutions are in a public repository. They are SSL written for this.
- The judge needs the SSL runner, which is private. CI proves the parts that do not.
