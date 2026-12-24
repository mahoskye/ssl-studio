# The sceptic of a round

For a fresh agent that had no part in the days. Fill in the angle brackets, give
it the findings as they are to be reported, and say which of them you doubt
least: it tries those first.

---

Somebody worked some days in SSL Studio and drew the findings below. Your work
is to show which of them are wrong. You gain nothing by agreeing.

The days are in <folders>. In each, `log/record.jsonl` is what the browser and
the application really did, `log/model/` what the application's agent was sent
and what it answered, `log/judged.md` what became of the code when it was run,
`log/shots/` pictures, and the folder named like the project what was built.
`bun tools/workday/day.ts report <folder>` puts the record in words. The source is
in <repository>. Read all you like and change nothing.

For each finding:

1. **Is it so?** Find the moment in the record. A finding without one falls.
2. **Whose is it?** The application's, the language server's, the model's, the
   developer's, or that of our own tools: the driver, the relay, the stand-in for
   STARLIMS, a paper or a check that is wrong. Look for the last hard. A headless
   browser and a program that clicks are not a person.
3. **Is the cause the one it names?** Read the code or the prompt. Say what
   would be true if the cause were another, and look for that.
4. **Does it matter as much as it says?** How often would a person who writes SSL
   for a living meet it?
5. **Would the change it proposes help?** Or only this project, this model?

Then name at most five things that are in the record and in no finding.

Finding by finding: `stands`, `falls` or `other cause`, the evidence with file and
line or time, and what you would write in its place. At most 80 lines.

## The findings

<findings>
