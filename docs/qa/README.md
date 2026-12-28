# Checking that SSL Studio works

How the app is checked before a change is called done, and what is checked
([ADR 0061](../adr/0061-checking-starts-from-everyday-tasks.md)). The steps
for an agent are in the `ssl-studio-qa` skill. What has been found and not
mended is in [FINDINGS.md](FINDINGS.md). A round of another kind, which carries a whole
project through the app and asks what gets in the way, is in
[TICKET-TO-TURNOVER.md](TICKET-TO-TURNOVER.md). A third kind works a day on one of
three standing projects with the agent, and is judged by running the result:
[WORKDAY.md](WORKDAY.md).

## The rules

1. **Everyday tasks come first.** A round starts by doing the tasks below in
   the running app, as a person would: keys and clicks, then a look at the
   screen and at the files on disk. The feature specs say what should happen
   when that is in doubt. They are not the list of what to check.
2. **A test counts when it notices a break.** `test/breaks.ts` breaks one
   thing a developer relies on and names the test that has to fail.
   `bun scripts/breaks.ts` proves it. A test that mentions a spec's ID, and
   passes, proves nothing of that ID. That every break is noticed is no measure
   of the tests: what faults drawn at random find is
   ([ADR 0118](../adr/0118-what-checks-the-app-is-itself-attacked.md)).
3. **A claim runs out with its code.** When the code of a break is
   rewritten, the suite fails until somebody has looked at the break again.
4. **Findings are ranked by harm** to somebody writing SSL, and a report has
   at most 12. What did not fit is one line at its end.
5. **Three passes at most,** then the user decides what is next. Hostile
   input (huge files, broken bytes, made-up diagrams) is a round of its own,
   with a limit agreed first.
6. **A round covers what changed:** the tasks the change touches, not every
   area of the app.
7. **No report beyond the findings.** A round ends with FINDINGS.md brought
   up to date. An article about it is written only when it is asked for.

## How harm is ranked

| Rank | What it means |
| --- | --- |
| `P1` | Work is lost, or wrong SSL can reach STARLIMS without the developer seeing it. |
| `P2` | A task cannot be finished, or the app says something that is not so. |
| `P3` | The task can be done, with a detour or a doubt. |

A gap of the language server counts like any other when the app says nothing
of it: the developer cannot tell whose it is.

A defect that needs input nobody would make by accident is one rank lower
than it would be otherwise.

## The tasks

Use a copy of `examples/due-dates`, in an instance with its own settings.
Each task is done when what it says can be seen, on screen and on disk. The
word in brackets is its name in `test/breaks.ts`.

1. **Find a script (`find`).** Open the project. Reach `AddWorkingDays` by
   quick open, by its procedure's name, and through Explorer. The right file
   opens at the right place each time.
2. **Write a procedure (`write`).** In a new script, write a procedure with
   parameters, an `:IF` and a call to a built-in function, taking what
   completion offers. Hover says what the function does, signature help
   follows the argument being typed, and the text is valid SSL at the end.
3. **Fix what Problems shows (`fix`).** Type `AND` for `.AND.` and open
   `src/Legacy`. Go to each problem from the list, mend one with a quick fix
   and the rest with Fix All. The list ends with only what cannot be mended
   by itself, and the app says so.
4. **Rename a procedure others call (`rename`).** Rename `Combine`, which is
   called by its full name, and `MaxWalkDays`, which is also reached through
   `:INCLUDE`. Save, and look at the disk. Then rename, undo and save. Either
   every caller has the name the procedure has, or the app shows what does
   not.
5. **Follow a call (`follow`).** From a call go to its procedure, find its
   other callers from where the cursor lands, go back, and find the same calls in the call graph.
6. **Replace across files (`replace`).** Replace a word in several scripts,
   leaving one match out. Only the chosen matches change, and each file as
   it was is in History.
7. **Save (`save`).** Save with format on save off, then on. Then change the
   file outside the app and save again. Only changed lines are formatted,
   and nobody's text is written over without a question.
8. **Close with unsaved work (`close`).** Type in a script and in a file that
   has no name yet, close the app, and open it again. Both texts are there,
   still unsaved.
9. **Go back to an earlier version (`restore`).** Save a script three times,
   compare with the first version, and restore it. Undo takes the restore
   back.
10. **Take a procedure to STARLIMS (`designer`).** Use Copy for Designer with
    the cursor in a procedure. The clipboard holds that procedure, whole and
    formatted. (The copy goes to the real clipboard: ask the user first.)
11. **Work a ticket (`ticket`).** Open `DEMO-101`, tick a task, change its
    status, and follow a link to a script. The file on disk has those changes
    and no others.
12. **Change a registry (`registry`).** Change a cell, add a row and sort, in
    a CSV file with quoted commas. The rows that were not touched are the
    same to the byte.
13. **Run a data source (`data-source`).** Run a `.ds` file with a parameter
    against the project's sample data. The rows are the ones the parameter
    asks for.
14. **Plan a change (`plan`).** Open the example's plan, change a step, and
    build one unit with the fake model. Nothing is written before it is
    accepted.
15. **Commit and share it (`commit`).** In a clone of a remote of your own,
    commit, amend the commit, push it, and pull what another clone pushed.
    What is on the remote is never written over, and a commit it has is
    neither amended nor undone.
16. **Take a suggestion from the agent (`agent`).** With a local model or the
    fake one, ask for a change, review it, and accept it. What was accepted
    is what is in the file. Never use a paid model without asking.

The tasks are also done by `test/running.*.test.ts`, in the app as it is built and
in a real browser ([ADR 0119](../adr/0119-the-everyday-tasks-are-tested-in-the-running-app.md)).
What a round finds in the app leaves a test there. `bun scripts/breaks.ts --part 2/4`
runs a quarter of the breaks, and with `--list` only says which.

Do the tasks at 1440×900, and at least one that needs the editor at 720×800,
in the other theme. The question at the narrow size is whether the task can
be done there. That nothing overflows does not answer it.
