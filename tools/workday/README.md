# The tool for working days

What it is for: [docs/qa/WORKDAY.md](../../docs/qa/WORKDAY.md). How to hold a round:
the `ssl-studio-workday` skill. It needs a Chromium (Playwright's or the system's;
`WORKDAY_CHROME` names another), opencode with the model configured, and the SSL
runner beside this repository (`SSL_RUNNER_DIR`).

| File | What it is |
| --- | --- |
| `round.ts` | The clock of a round, and which findings it mends |
| `day.ts` | Starts a day, and carries out what the developer does |
| `trial.ts` | The agent alone, with the same clicks each time, then judged |
| `hand.ts` | Pieces of work: fill a file, stage, commit, push, close a ticket |
| `browser.ts` | The browser of a day, over the DevTools protocol |
| `look.ts` | What is on the screen, as text |
| `relay.ts` | Between opencode and the one model of the day |
| `lims.ts` | The stand-in for STARLIMS, `lims` in the app's terminal |
| `judge.ts` | Runs what was built against the checks |
| `honest.ts` | Whether the developer kept to the screen |
| `report.ts` | The record in words, and days beside each other |

## Pieces of work

What goes the same way each time is one command: `open`, `run`, `line`, `fill`, `stage`,
`unstage`, `commit`, `answer`, `tick`, `close` and `push`; `work` takes several, a line
each. They make the presses a person makes, and the record has each of them. They wait
for what has to come and no longer, type nothing while a question of the app is open,
and compare the file on the disk. None answers a question by itself. Do a thing by hand
the first time it comes in a day, and look at it: a piece of work finds no friction.

`test/running.hand.test.ts` checks them against the running app.

## The time

A day lasts 45 minutes (`start … --minutes`). In the last ten each answer says how many are
left. After it `day` takes notes and nothing else. A round has two hours
([ADR 0129](../../docs/adr/0129-a-round-has-two-hours-and-the-tool-holds-it-to-them.md)).

## The folder of a day

- `brief.md` is what the developer is told, `day` the command they use.
- The folder named like the project is what is open in the app.
- `home/` is the home folder the app sees: its settings, opencode's, the browser's.
- `log/` is the record: `record.jsonl`, `model/` with each request to the model,
  `shots/`, `judged.md`, and what the app and the host said.

## A project

- `project.json`: the title, what the clock says, and what happens on the way.
- `papers/`: what is in `_inbox` at the start. `dba-tables.sql` and `dba-seed.sql` are
  also the database.
- `schema` in `project.json`: the SQL files in the project's own tree that make the database, for a project
  whose tickets change it. `papers/` then needs none. A file can lie in a folder beside the project
  (`../labbase/schema/labbase.sql`), and `lims` leaves out those that are not there yet.
- `later/`: the papers that come with an event, and the scripts for `run`: what somebody else does
  meanwhile, such as a colleague who pushes.
- `beside` in `project.json`: folders with scripts beside the project's own, such as a shared library in
  a repository of its own. `lims` and the judge read them too. The project's `start.ts` makes them.
- `checks.ts`: the checks, and the faults that prove them.
- `reference/`: a solution that passes them all, with every event taken in.

The tickets have to name every script, parameter, return value and code that a check
goes by. What a check asks and no paper says is a fault of the check.

After a change to a project: `bun tools/workday/judge.ts --prove`. It runs the reference,
each fault, and nothing at all: a check that holds with no script there proves nothing.
