# Spike: what does a local model do better with room, and with better prompts?

**Date:** 2026-12-24. **Decides:** the prompts and limits of
[ADR 0073](../adr/0073-a-model-is-told-what-it-has-room-for.md) and
[ADR 0074](../adr/0074-the-agent-panel-holds-the-question-and-the-answer.md).

**Method.** One local model, Qwen 4 35B-A3B with 512K tokens of context, through
opencode 2.6.7 and the app's own adapter. An invented project for a cold store,
with six tickets, four tables and a few scripts, was worked as a developer
would. Each prompt was then asked again several times, before and after a
change. Three to eight runs a setup show which way things go, not exact shares.

## The answer

**Facts and a fixed form help more than room or reasoning.** The model was
right when the prompt held the fact, and guessed when it did not. More context
matters because the facts then fit. Telling it what not to do helped little.
Telling it exactly how to begin and what to fill in helped every time.

## What was measured

### Building from a plan

- **Before:** 1 of 8 procedures right, none clean at the first try, 187 seconds.
- **After:** 4 to 7 of 8 right, up to 6 clean at the first try, 46 to 83 seconds.
- **What did it:** the tables, how each script is called, what the usual
  built-ins return, small procedures, and findings that quote their line.

### The second opinion

- **Before:** 8 points, of which 3 were real.
- **After:** the real faults in 3 of 3 runs, in 28 to 38 seconds. The prompt
  makes the model walk the chart step by step and then list faults.
- **Good code** was left alone in 1 of 3 runs. It still finds something to say.

### Tidy

- **The structure step** wrote 225 unchanged lines in 50 seconds. As edits it
  takes 9 to 16 seconds.
- **Verify** took 60 seconds for 110 lines. With the difference in front of it
  it takes 14 to 18 seconds for 10, and found a planted fault in 4 of 4 runs
  where it had found it in 2 of 4.

### The chat

- **A question about a fault:** with low reasoning 4 of 4 answers were right, in
  159 seconds or more. Without reasoning it takes some 22 seconds, and is wrong more often.
- **A review command** that fixes the form takes 25 to 42 seconds and some 30
  lines. Before it took 79 to over 110 seconds and 160 to 294 lines.
- **Code nobody asked for** came with 2 of 4 answers, and with 0 of 5 once the
  prompt said to do what is asked and nothing beside it.
- **A handover** named five scripts that do not exist. Told which scripts the
  project has, it named only those.

### The tests of a plan

- **Before:** no test wrote a row. Each named a precondition, and the test that
  nothing happens passed on an empty database.
- **After:** 12 to 39 inserts in each of 3 runs, every test rolled back, and the rows of
  "nothing happens" stood just short of the limit. An example to follow did
  this, with the tables in the prompt.

### Fixing errors in proposed code

- 14 to 18 findings went to none in 14 to 49 seconds.
- Without the list of SSL's functions, an unknown function was hidden behind a
  call to a procedure of that name. With the list, 4 of 4 runs used real functions.
- The list is some 5,000 tokens. In the chat it cut invented functions from 2
  of 8 replies to none, and the share of clean replies stayed the same. So it
  is sent only with a fix, when a function is not known.

## What went wrong

- **Tools left open.** opencode 2.6.7 has tools the old list of what to deny did
  not name. One turn took 53 steps and 625,880 tokens, and gave no answer.
- **Comments that end in `*/`** still come in some 3 of 11 replies. In SSL a
  comment ends at the semicolon. The language server finds them.
- **A hint that names a remedy** is followed to the letter. "Invoke with
  `ExecFunction`" made the model invent a script to invoke.

## Not known

- How other models do. The prompts were tuned on one.
- Whether the code works in STARLIMS. The language server checked it, and a
  person read it.
