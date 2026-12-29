# A working day in SSL Studio

Three projects that stand ready to be worked, each by a developer who has never
seen it, with SSL Studio's own agent writing the code first. A day answers two
questions: **does what was built hold when it is run,** and **what in the
application got in the way.** How to hold a round is in the `ssl-studio-workday`
skill, the decision in [ADR 0077](../adr/0077-a-working-day-is-worked-on-standing-projects-and-judged-by-running-it.md).

It stands beside two others. The tasks in [README.md](README.md) ask whether a
feature works. [TICKET-TO-TURNOVER.md](TICKET-TO-TURNOVER.md) walks one project
that is invented anew, slowly and by one auditor. Here the projects stay the same, so
that days can be compared: before and after a change, one model with another,
somebody new with somebody who knows the application.

## The projects

| Project | What is hard |
| --- | --- |
| `cold-store` | State between calls, two rules that change, a notice that must not repeat |
| `analyzer-dcu` | Text in, settings from tables, numbers, all or nothing |
| `section-report` | Time limits to the minute, who may see what, exact text out |

- **`cold-store`:** freezers and refrigerators call in their temperature every 30
  minutes. It is stored and logged when it changes. More than two degrees from the
  base temperature, the head of bio storage and the director are told. A unit that
  falls silent is noticed.
- **`analyzer-dcu`:** a new analyzer is registered with its data capture settings,
  its run files are read, and the results saved, with what cannot be placed set aside.
- **`section-report`:** a section head asks for the samples of the section with status,
  start and expiry, with what has expired and what has 24 hours left, also as a file.

Each has the papers of a real beginning: an export of tickets, tables from a DBA, a
message or a file from the other system. **Two things happen on the way** and change
what was built: a mail with a rule nobody had thought of, and a ticket that was
changed after it was finished. All of it is invented.

## The developers

A developer is a model and what it knows of the application: a **newcomer** knows
nothing, a **regular** knows where things are, an **old hand** has read the guides. Their
brief is the same but for that. The agent inside the application is the model the
user has chosen there, in every day of a round.

A newcomer shows what cannot be found, an old hand what does not work as described.

## The agent alone

A day shows what is wrong. It cannot say what a change is worth, since every developer
does something else. For that there is the **trial**: the same clicks each time take the
tickets in and ask for one after the other, nobody helps, and the judge counts what holds.
It compares two builds of the application, two models or two settings.

- **Never beside a day, and what is compared side by side.** All share one model, and a
  trial that waits in its queue measures the queue. The first one was thrown away for that.
- **More than one of each.** The same trial twice gives two numbers. A difference counts
  when it is larger than that.

## What is known at the end

1. **What holds.** The judge runs the scripts against checks that the developer never
   sees, one for each thing the tickets ask. Each check is proven: a reference solution
   passes it, a fault put into that solution fails it, and so does an empty project.
   That is not enough by itself ([below](#what-a-check-must-stand)).
2. **What happened.** The browser, the calls of the application and the requests to the
   model are recorded: steps, steps that hit nothing, text typed into code by hand,
   turns of the agent and their length, notices, errors.
3. **What it was like.** The developer's ledger, written as things happen, weighed 0 to 3.

The three are held against each other. A developer who reports success the judge does not
see was misled by something. A long wait nobody wrote down was still a wait.

## What a check must stand

On 28 December 2026 somebody who had not written the checks of a finished day planted
100 faults that its papers forbid. The checks, all proven as above, let 37 of them pass
([ADR 0118](../adr/0118-what-checks-the-app-is-itself-attacked.md)). They held where they ran something or compared rows. They failed where they
read a text, and most where the way counts and not the evening: what was in which commit,
and what had been pushed when. Hence:

1. **Every rule of the house gets a check, asked both ways.** Go through the conventions
   sentence by sentence. Ask whether all is there, and whether there is anything more.
2. **Write the wrong sentence with the same words, and see it refused.** A check that
   looks for words passes the opposite too. Hold a number together with what it belongs to.
3. **Judge the way.** Where the papers say how the work is done, take every commit and
   every state of the remote, and run the tests on each.
4. **For "as before", take the questions out of the old code:** each branch, both sides of
   each limit, nothing instead of a value, the same thing twice.
5. **A check does not tidy up what it judges.** Before it puts rows back, takes out comments
   or joins two parts, it looks at what that would hide.

The expected value comes from the paper and never from the reference: a reference with two
rows in the wrong order refused everybody who had followed the paper. Then somebody else
plants faults, and writes right solutions that look different. How many of each come out
wrong is what a set of checks is worth.

## From a day to a change

- **A finding needs its moment** in the record, and a second look by somebody who
  gains nothing by it: the sceptic, whose brief comes with the skill.
- **Ask first what the agent was told.** What looks like a weak model is often a fact
  the application had and did not pass on.
- **Rank** by how often a developer meets it, times how much it costs. Defects are ranked
  as in [README.md](README.md#how-harm-is-ranked).
- **At most ten changes** to a round, picked by its clock, in two hours
  ([ADR 0129](../adr/0129-a-round-has-two-hours-and-the-tool-holds-it-to-them.md)). They are read
  once. What a change brings in and one try does not mend is taken back out.
- **What a change is worth** says the trial before and after it, and the same project by the
  same kind of developer again. One day against one is a direction, not a
  measure.
- **Nothing is made to fit a project.** The checks, the papers and the names in them never
  go into a prompt of the application.

## What stays

- The projects, their checks and the tool, in `tools/workday/`.
- What was learned: a test, a finding, an entry in the roadmap, an ADR.
- **Not the days.** What was built and recorded lies outside the repository and is
  deleted when the review is over.

## Limits

- The stand-in for STARLIMS is a compatibility runtime, a separate and private project.
  Without it nothing can be judged.
- The developer is a program. It does not tire, reads all of a page and minds a
  small target less than a person does. It is no judge of looks.
- The browser host is not the desktop app: no recycle bin, no file dialogs of the system.
- The days of a round share one model, so a turn takes longer than with one person.
