# ADR 0022: Source control is the user's own git

**Status:** Accepted; what it says on branches and conflicts is superseded by
[ADR 0085](0085-branches-are-made-and-merged-here-and-a-conflict-is-settled-in-the-file.md)
**Date:** 2026-11-19, changed 2026-12-24
**Decided by:** the agent's draft, written from step 8 of
[the audit's build plan](../VSCODE-AUDIT.md#the-build-plan). The user went
through it on 2026-12-24 and opened it in two places: fetch, pull and push
"with own git", and changing the last commit "only if not pushed".

Under [ADR 0009](0009-nothing-is-lost-or-destroyed-without-a-say.md) and
[ADR 0020](0020-the-shell-does-what-vs-code-does-and-stays-its-own.md).

## Context

- Work on STARLIMS scripts is kept in git like other code, and the IDE
  showed nothing of it: not the branch, not what had changed.
- Git can be reached through a library or through the program itself.
- Some of what git does leaves the machine (fetch, pull, push), and some
  of it destroys work (discard, reset, a forced checkout).
- The first draft kept everything on this machine. Getting others' work and
  sending one's own then meant leaving the IDE several times a day.

## Decision

- **The backend runs the git that is on the machine.** No library is
  added. With no git, or outside a repository, the panel says so and the
  rest of the IDE is as it was.
- **Fetch, pull and push, only when asked.** Nothing goes to or comes from
  a remote by itself: no fetch on a timer, none when a folder is opened.
- **The sign-in is the machine's.** The IDE has no accounts and asks for no
  password. What git has been set up with (a credential manager, an SSH
  key) is what is used, and git is told not to ask at a terminal nobody
  sees. A password that stands in a remote's address is never shown.
- **A push sends this branch, and is never forced.** Where the remote has
  commits this branch does not, the IDE offers to pull first. A branch with
  no copy there, or one that follows a branch of another name, is published
  only after a question.
- **A pull merges only after a question.** Where both sides went on, it says
  how many commits each has. What the user's git is set up to do instead (to
  rebase, or to refuse) counts. Conflicts are left to be settled in the files.
- **The last commit can be changed while no remote has it.** It can be
  amended (what is staged is added, and the message can be changed) or
  undone, which leaves its changes staged. As far as this machine knows from
  its last fetch: once any remote branch has the commit, both are refused.
- **Nothing else that was committed is rewritten.** There is no rebase, no
  hard reset and no forced checkout here.
- **Branches are switched and work is stashed** in the IDE. Unsaved files are
  asked about first.
- **A file's name is a name.** Git is told to read every name as written,
  not as a pattern, and is asked from the workspace's folder for the file
  in it. A question git could not answer is an error, never a "no".
- **A workspace inside a larger repository sees its own folder.** A
  commit is the repository's and takes what is staged above the folder
  too; the panel says how many such files there are.
- **A commit is git's own.** It is made with the user's name as their git
  has it, and runs the checks their repository runs. When git refuses,
  the IDE shows git's words and changes nothing.
- **Discarding asks, and keeps a copy.** The safe answer is the default.
  The file as it was goes into its local history first. A file git does
  not follow goes to the trash, not out of existence.
- **A change is shown, not edited, beside what git has of it.** The file
  is edited in its own tab.
- **The margin compares with what is staged,** so that staging a change
  clears its marks, as in VS Code.

## Consequences

- One step to a remote runs at a time, beside git's other work: the panel
  answers while a slow server is waited for. It is given up after five
  minutes.
- Where git has no sign-in that works by itself, a fetch fails and says
  what git said. It is set up once, outside the IDE.
- What a remote has is known as of the last fetch. The numbers beside the
  branch can be out of date until then, and so can the check on the last
  commit.
- In a read-only folder nothing is fetched, pulled or pushed.
- A commit made outside the IDE is seen only when the window is come back
  to, or a file changes.
- A repository's own checks run inside the IDE's commit and may take
  time; the button waits for them.
- Which git runs, and how it is set up, is the machine's business: a
  different git on another machine may answer differently.

## Not decided

- Accounts in the app, one "Sync" for a pull and a push, and pull requests
  and issues are on the [roadmap](../ROADMAP.md).

## Changes to this draft

- 2026-12-24, on the user's word: fetch, pull, push, amend and undo. The
  title said "and stays on this machine", and the rules "Only what stays on
  this machine" and "Nothing that was committed is rewritten" are replaced.
  Switching branches and stashing, built meanwhile, are written down.
