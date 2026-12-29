import { expect, test } from "bun:test";
import { codeBlocks, codeLines, linesAndCode } from "../src/shared/markdownCode";

const lf = (...lines: string[]) => lines.join("\n");
/** The lines that are code, from 0, and what the code says. */
const read = (...lines: string[]) => codeBlocks(lf(...lines)).map(({ first, last, code }) => [first, last, ...code]);

test("code is found where a reader of Markdown has it: on an item's own line, set in below one, in a quote", () => {
	expect(read("1. ```sql", "   select 1", "", "     from wells", "   ```", "", "after")).toEqual([[0, 4, "select 1", "", "  from wells"]]);
	expect(read("- a", "  - b", "", "    ~~~", "    # stage", "    ~~~", "after")).toEqual([[3, 5, "# stage"]]);
	expect(read("1. a", "", "\t```", "\tstage", "\t```", "after")).toEqual([[2, 4, "stage"]]);
	expect(read("> - ```", ">   stage", ">   ```", "> after")).toEqual([[0, 2, "stage"]]);
	expect(read("1. ```", "   a", "   ```", "2. ```", "   b", "   ```")).toEqual([[0, 2, "a"], [3, 5, "b"]]);
});

test("code ends at its own mark, and one that nobody ends goes no further than its item or quote", () => {
	expect(read("````md", "```", "~~~", "```", "````", "after")).toEqual([[0, 4, "```", "~~~", "```"]]);
	expect(read("- ```", "  stage", "after", "```", "x", "```")).toEqual([[0, 1, "stage"], [3, 5, "x"]]);
	expect(read("> ```", "> stage", "after")).toEqual([[0, 1, "stage"]]);
	expect(read("a", "```", "stage")).toEqual([[1, 2, "stage"]]);
	const [open] = codeBlocks("a\n~~~~ sql\nstage");
	expect([open!.closed, open!.within, open!.mark, open!.lang, open!.from, open!.to]).toEqual([false, false, "~~~~", "sql", 2, 16]);
});

test("a span, four blanks and the properties of a document are no block of code, and HTML round one changes nothing", () => {
	expect(read("```sql``` is a tag", "", "    ```", "    x", "    ```")).toEqual([]);
	expect(read("---", "note: |", "  ```", "---", "```", "x", "```")).toEqual([[4, 6, "x"]]);
	expect(read("<details>", "```", "# x", "```", "</details>")).toEqual([[1, 3, "# x"]]);
	expect(codeBlocks("a\r\n```c#{1,3} x\r\nb\r\n\r\nc\r\n```\r\nd").map(({ code, lang, from, to }) => [code, lang, from, to])).toEqual([[["b", "", "c"], "c#", 3, 29]]);
	const inCode = codeLines("a\n- ```\n  b\n  ```\nc");
	expect([0, 1, 2, 3, 4].map(inCode)).toEqual([false, true, true, true, false]);
});

test("for writing out line by line, code on an item's own line has the next one", () => {
	const { lines, code } = linesAndCode("- [ ] a\n\n10. ```sql\n    x\n    ```\n> - ```\n>   y\n>   ```");
	expect(lines.slice(0, 4)).toEqual(["- [ ] a", "", "10. ", "    ```sql"]);
	expect([...code].map(([line, block]) => [line, block.last, ...block.code])).toEqual([[3, 5, "x"], [6, 8, "y"]]);
});
