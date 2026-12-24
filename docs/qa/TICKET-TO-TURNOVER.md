# From ticket to turnover: a user experience audit

The tasks in [README.md](README.md) ask whether a feature works. This audit
asks something else: whether SSL Studio **gets out of the way** of somebody
who has a project to deliver. One auditor carries one invented project from
an empty folder to turnover, using everything a developer would, and writes
down each place where the tool took attention away from the code.

It is a round of its own, run when it is asked for. The rules that hold for
every round still hold: findings are ranked by harm, a suspicion is not a
finding until it was seen, and no paid model is used.

Its shorter sister is [WORKDAY.md](WORKDAY.md): three projects that stay the
same, worked with the application's agent, and judged by running what was built.

## What it is measured against

SSL Studio exists to take load off the developer. The six promises:

1. **The code is the focal point.** Whatever is opened to help leaves the
   editor in sight, and one key goes back to it, at the same place.
2. **Nothing has to be remembered** that the app already knows: the ticket,
   the open question, where the work stopped, what is left to do.
3. **A tool does not get in the way.** No question without a reason, no
   notice that has to be dismissed to go on, no detour for a common act.
4. **Everything can be written down** where the work is done, in seconds,
   and found again: what was asked, decided, built, tested and handed over.
5. **AI supports and never leads.** It is there when asked for. Nothing it
   makes appears unasked, comes first on a surface, or is needed to finish.
6. **It is fast and lean.** The app answers at once, and shows no more than
   the step at hand needs.

## The project

**Each audit starts from nothing.** This plan is all that is kept of one. The
project and the papers that come with it are invented anew: one that was
walked before shows the auditor the way, and finds less.

Before stage 1, somebody other than the auditor writes the papers, about a
small matter of a lab that no audit has had. They are in an `_inbox/` in an
otherwise empty folder, as in a downloads folder: named by who sent them, not
by what the app wants.

- **An export of tickets:** an epic with three stories, a bug in an inherited
  script and a turnover task.
- **Tables from a DBA,** and a seed for them.
- **A message** as another system sends it.
- **A legacy script** nobody owns, with the bug in it.
- **For stage 6, held back until then:** an answer from QA with a rule the
  tickets do not have, and a second export in which a finished ticket changed.

All of it is SSL and text written for the audit, with no real names.

Four things happen while the work is under way, because they always do:

- **An answer arrives** that adds a rule the ticket does not have.
- **The ticket changes** under work that is already done.
- **A production bug comes first,** in the middle of something else.
- **The day ends** in the middle of a procedure.

## The stages

Each stage names what is to be true at its end, on screen and on disk. How
to get there is for the auditor to find, first without help and without
reading the source: what cannot be found is a finding.

| Stage | Done when |
| --- | --- |
| 1. Arrive | The folder is a project, under Git, and a new colleague could read what it is |
| 2. Take in | The tickets are in, tied to each other; tables, message and legacy code have a place |
| 3. Understand | What is unclear is a question, what is settled is a decision, both tied to the ticket |
| 4. Design | The first story has a plan or a spec that names its cases |
| 5. Build | All three stories are written in SSL, with no problem left unexplained |
| 6. Be interrupted | The four events were taken in, and the work went on where it stopped |
| 7. Mend the old | The legacy bug is fixed, and what calls it is known |
| 8. Test | Test scripts run, and each acceptance line has a test that would fail without it |
| 9. Document | Tables, settings, decisions and the project's state are true of the code |
| 10. Review | The change was read as a diff and committed in pieces that name their ticket |
| 11. Turn over | QA has a release packet, a manifest and a way back, and the tickets are closed |
| 12. Come back | After a restart, a colleague can say what is done and what is next in a minute |

Use each of these at least once where it would help, and say where it did
not: completion, hover, signature help, quick fix, rename, go to definition,
references, blocks, call graph, plan, templates, snippets, search and
replace, split view, history, registry table, schema documents, data source
runner, terminal, Health, the agent with a local model, export.

## What is written down on the way

The auditor keeps a ledger, one entry for each thing tried:

- **Goal,** and what was tried first. A wrong first guess says more than a
  slow right one.
- **Steps:** clicks, keys and choices it took, and what it takes in VS Code,
  Jira or Excel when there is such a thing.
- **Away from the code:** did the editor leave the screen or lose its place?
- **Carried in the head:** what had to be remembered from one place to the
  next, such as a key, a path or a name.
- **Weight:** 0 none, 1 noticed, 2 annoying the third time, 3 I would leave
  the app to do this.

Time is measured by the page's own clock, not by feel, for: the first
open, opening a script, completion, save, search, and switching views.

## From ledger to change

1. **Group** the entries by cause. Twenty entries can be one cause.
2. **Rank** by how often a developer meets it times its weight, not by how
   easy it is to mend. A defect is ranked as in README.md.
3. **Plan** at most ten changes. Each says which promise it serves, what
   gets smaller (steps, notices, things to remember), and how to see that.
   Taking something away comes before adding something.
4. **Build** them, each with a test that notices when it breaks.
5. **Walk the path again** in a new profile, and count again. A change that
   did not make its number smaller is taken out.
6. **Write down the rest:** defects in [FINDINGS.md](FINDINGS.md), missing
   abilities in the [roadmap](../ROADMAP.md) with what the audit saw.

## What stays, and for how long

- **The project, its papers and the ledger** lie outside the repository, and
  are never committed. They are there while the results are being reviewed,
  and are deleted when the user says the review is done.
- **What was learned** stays where it belongs: a mended defect in its test, an
  open one in FINDINGS.md, a missing ability in the roadmap, a rule in an ADR.
  None of them points into the project of an audit.

## Limits

- A copy of the project, an instance with its own settings and its own home
  folder. No credentials reach the agent, so that only a local model can be
  asked.
- No forms, client scripts or code-behind, and no suggestions that appear
  while typing: both were decided against for now.
- SSL facts come from `starlims-lsp`. A gap there is written down as one,
  and not worked around in the app.
- The browser host cannot use the system's trash or file dialogs, and reads
  an export only from inside the open folder. That is the host, not the app.
