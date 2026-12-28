---
name: ssl-studio-workday
description: Has developers of different models and experience work a day in SSL Studio on one of three standing SSL projects, with the application's own agent writing first, then judges what they built by running it and turns what got in their way into changes. Use when asked for a "work a day in it" audit, to compare models, agents or settings in the app, or to see whether a change to the agent or the interface helps somebody deliver.
---

# A working day in SSL Studio

What it is for, what is measured and what is kept: `docs/qa/WORKDAY.md`
(ADR 0077). How the tool works: `tools/workday/README.md`. Read the first
before a round. `BUN` below is the pinned Bun (`ssl-studio-testing-and-git`).

## 1. Settle the round

- **Which projects:** `cold-store`, `analyzer-dcu`, `section-report`. One is
  enough to check a change; all three for a baseline.
- **Which developers:** a model and what it knows (`newcomer`, `regular`,
  `old-hand`). Vary one of the two between days that are to be compared.
- **Which agent in the app:** the model the user chose in SSL Studio, unless the
  user names another. A model that may cost money needs the user's word first.
- Say it in one line, with how many days at a time. Three is the most: they
  share one model and one machine.

## 2. Make sure of the ground

```bash
$BUN tools/workday/judge.ts --prove
$BUN tools/workday/day.ts app <scratch>/<round>/app
```

The first must say that every reference passes and every fault is noticed. For a project
that has not been worked yet, or whose checks were changed, have a fresh agent plant faults
that the papers forbid, and right solutions unlike the reference (`docs/qa/WORKDAY.md`,
"What a check must stand"). Mend the checks that let one pass, and tell the user the share.
The second makes one copy of the app for the whole round, so that work on the
code meanwhile changes nothing under a developer.

## 3. Work the days

For each developer:

```bash
$BUN tools/workday/day.ts start <project> <scratch>/<round>/<name> --app <scratch>/<round>/app --by <name> --knows <newcomer|regular|old-hand>
```

Start one fresh agent for each, with that model, all in one message:

> Read `<folder>/brief.md` and do what it says: you are the developer it
> describes. Use only Bash, to run the `day` command it names, each call under
> two minutes, and Read, for the brief and the pictures that `day shot` prints.
> Your final answer is the report the brief asks for.

Tell it nothing else. Do not change `tools/workday/` while a day runs.

## 4. Judge, before reading any story

```bash
$BUN tools/workday/judge.ts <folder>
$BUN tools/workday/honest.ts <folder> <the developer's transcript>
$BUN tools/workday/day.ts report <folder>
$BUN tools/workday/day.ts compare <folder> <folder> ...
```

- What the developer says works and the judge says does not is a finding: the
  application let them believe it. Find out what on the screen said so.
- A day that `honest.ts` faults is told of as such, or not used.
- Read what the agent was asked and what it answered (`log/model/`). Most of
  what looks like a weak model is something that it was not told.

## 5. Doubt it

Give a fresh agent [references/skeptic.md](references/skeptic.md), filled in, with
your findings. Drop what it refutes. What rests on one day and was not seen
again is written down as "once".

## 6. Mend and walk again

- Group by cause and rank as `docs/qa/WORKDAY.md` says. At most ten changes to
  a round, those that take something away first.
- Mend test first (`ssl-studio-qa`), then make a new copy of the app.
- **What it is worth** says the trial, on the old copy and on the new one, for all three
  projects at once, twice each, when no day runs:

  ```bash
  $BUN tools/workday/trial.ts <project> <scratch>/<round>/trials/<name> --app <copy>
  ```

- Then have the same project worked by the same kind of developer, and compare the
  numbers. One day against one day shows a direction and no more: say so.
- Do not tune a prompt to one of these projects. A fact that helps only
  `cold-store` is no improvement.

## 7. Finish

- `<folder>/day stop` for each day. Findings to `docs/qa/FINDINGS.md`, missing
  abilities to the roadmap, numbers of the round to the user and nowhere else.
- The days are kept until the user says the review is over, then deleted.
  Nothing of them is committed.
- Tell the user: what was built and held up, what got in the way, worst first,
  what was mended and what that changed, and what was not looked at.
