# ADR 0135: One reader says where code is in a document

**Status:** Accepted
**Date:** 2026-12-29
**Decided by:** the agent, in the mending of a finding of 2026-12-26.

## Context

- About forty places went through a Markdown document line by line to pass over
  its code, each with a few lines of its own that looked for the marks round it.
- Of code that begins on the line of a list's item (`1.` and the marks after
  it) most of them saw only the end, and took that for a beginning. In Word and
  Jira all that came below was code, on paper a chart below it stayed text.
- Code four blanks in, as below an item in an item, was not seen, or was seen
  and never ended. Code in a quote was taken for words. Code that nobody ends
  in an item went on to the end of the document, not to the end of the item.
- The rules had been written out by hand more than once, and each case mended
  left out another.

## Decision

- **Where code is, `src/shared/markdownCode.ts` says.** It asks the parser that
  the document editor draws with. A place that needs to know asks `codeLines`
  or `codeBlocks` and has no pattern for the marks of its own. `fenced` in
  `catalog.ts` is the same answer as places in the text.
- **What writes a document out line by line takes `linesAndCode`.** It gives an
  item and the code on its line a line each, and the code without the room that
  the item or quote takes. A quote in it is had from `quoteAt`. The document is
  read once: lines that were moved or taken out of a quote are not read again,
  since as a text of their own they can say something else.
- **HTML round code changes nothing.** The app draws the Markdown in a
  `<details>` itself, so code right under its tag is code here.
- This is Markdown only. What the code says is the language server's
  (ADR 0003).

## Consequences

- To read a note of 300 kilobytes that is full of code takes about 81
  milliseconds, where the old scan took 14. The last document read is kept, so
  asking again about the same text costs nothing.
- Replies of the agent keep the scan in `markdownFences.ts`: they are read while
  they come in, and a block that is cut short there has rules of its own.
- Formatting code within a document keeps `fencedFormat.ts`, which also says how
  each line is written back.
