// Writing a document in Live, as in the everyday tasks `write` and `ticket` (docs/qa/README.md), in the running app.
import { expect, test } from "bun:test";
import { DOUBLE, inApp, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

const crlf = (...lines: string[]) => lines.map((line) => `${line}\r\n`).join("");
const lf = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");
/** What completion offers in a document. It stands in the editor, of which `look` tells the lines only. */
const OFFERED = ".cm-tooltip-autocomplete";
/** The middle of these words in the document: `click` finds only what is a button, a link or a box. */
async function words(app: RunningApp, text: string): Promise<{ x: number; y: number }> {
	let at: { x: number; y: number } | null = null;
	const find = `(() => {
		const walk = document.createTreeWalker(document.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
		for (let node; (node = walk.nextNode()); ) {
			const from = node.data.indexOf(${JSON.stringify(text)});
			if (from < 0) continue;
			const range = document.createRange();
			range.setStart(node, from);
			range.setEnd(node, from + ${text.length});
			const { x, y, width, height } = range.getBoundingClientRect();
			return { x: x + width / 2, y: y + height / 2 };
		}
		return null;
	})()`;
	await app.until(`in the document: ${text}`, async () => (at = await app.measure(find)) !== null);
	return at!;
}
/** The middle of the thing with that number among those that fit. */
const nth = (app: RunningApp, selector: string, n: number) =>
	app.measure<{ x: number; y: number }>(`(() => { const { x, y, width, height } = document.querySelectorAll(${JSON.stringify(selector)})[${n}].getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()`);
/** In the end the keyboard is there, nothing stands in front, and these notices came and no other. */
const comesTo = (app: RunningApp, keyboard: string, ...notices: string[]) =>
	app.until(`the keyboard on ${keyboard}, and said: ${notices.join(" ") || "nothing"}`, async () => {
		const now = await app.front();
		return now.keyboard === keyboard && !now.dialogs.length && now.notices.sort().join("\n") === notices.sort().join("\n");
	});

test("lists, numbers and tasks go on by themselves while a document is typed, and the file keeps its line ends", inApp({ files: { "docs/notes.md": crlf("# Field notes", "", "See the list."), "docs/other.md": "# Other\n" } }, async (app) => {
	await app.open("notes.md");
	await app.keys("mod+end");
	await app.type("\n- pump\nhose\n\tshort\n\n\n9. read\nwrite\n\n\n- [x] tape\nlamp\n\n\nSee **[the old list](other.md)**.\n\nThe well is ");
	await app.keys("mod+b");
	await app.type("dry");
	await app.keys("mod+b");
	await app.type(", not ");
	await app.type("frozen");
	await app.keys("mod+shift+left", "mod+i", "mod+s");
	await app.saved("docs/notes.md", crlf("# Field notes", "", "See the list.", "", "- pump", "- hose", "  - short", "", "9. read", "10. write", "", "- [x] tape", "- [ ] lamp", "", "See **[the old list](other.md)**.", "", "The well is **dry**, not *frozen*").slice(0, -2));
	// Away from the cursor the marks are hidden, and what is between them is bold.
	await app.sees("See the old list.", ".cm-editor");
	expect(await app.measure<boolean>("[...document.querySelectorAll('.cm-content *')].some((each) => each.textContent === 'the old list' && Number(getComputedStyle(each).fontWeight) >= 600)")).toBe(true);
	expect(app.disk("docs/other.md")).toBe("# Other\n");
	await comesTo(app, "the document editor");
}));

test("a task is ticked with the mouse and with its key, also in a callout, and nothing else in the file changes", inApp({ files: { "docs/round.md": crlf("# Round", "", "- [ ] Read W-01", "  - [x] Clean the tape", "- [ ] Read W-02", "", "> [!todo] Later", "> Before the snow:", "> - [ ] Mark the shaft", "", "* [ ] Lock the gate") } }, async (app) => {
	const round = app.disk("docs/round.md");
	await app.open("round.md");
	await app.sees("1/5 tasks");
	const boxes = ".cm-content input[type=checkbox]";
	await app.click(await nth(app, boxes, 1));
	await app.click(await nth(app, boxes, 3));
	await app.click(await words(app, "Lock the gate"));
	await app.keys("alt+c", "mod+s");
	const ticked = round.replace("[x] Clean", "[ ] Clean").replace("[ ] Mark", "[x] Mark").replace("[ ] Lock", "[x] Lock");
	await app.saved("docs/round.md", ticked);
	await app.sees("2/5 tasks");
	// Each tick is taken back by itself, and the keyboard is still in the text.
	await app.keys("mod+z", "mod+s");
	await app.saved("docs/round.md", ticked.replace("[x] Lock", "[ ] Lock"));
	await app.keys("mod+z", "mod+z", "mod+s");
	await app.saved("docs/round.md", round);
	// In Read a task is ticked as well, and that is all that can be changed there.
	await app.click("Read");
	await app.click(await nth(app, boxes, 3));
	await app.type("x");
	await app.keys("enter", "mod+s");
	await app.saved("docs/round.md", round.replace("[ ] Mark", "[x] Mark"));
}));

const NOTES = lf("# Notes", "", "The price list is long.", "", ...Array.from({ length: 60 }, (_, n) => `${n + 1}. A well`));

test("a link is written by the name that is offered, leads to its heading, and Back returns to the place it was followed from", inApp({ files: { ...WELLS, "docs/notes.md": NOTES, "docs/Round no.2.md": lf("# Round no.2", "", "## Morning", "", "Cold.", "", "## Evening", "", "Late."), "docs/north/gauges.md": "# Gauges of the north\n", "docs/south/gauges.md": "# Gauges of the south\n" } }, async (app) => {
	await app.open("notes.md");
	await app.keys("mod+end");
	await app.type("\nSee [[Round");
	await app.sees(/"Round no\.2\.md docs\/Round no\.2\.md" \(selected\)/, OFFERED);
	await app.keys("enter");
	await app.type(", [[Round no.2#Ev");
	await app.sees(/"Evening H2" \(selected\)/, OFFERED);
	await app.keys("enter");
	// Of two files of one name the folder says which.
	await app.type(" and [[gauges");
	await app.sees("docs/south/gauges.md", OFFERED);
	await app.keys("down", "enter");
	await app.type(".");
	// An address that is pasted on a word that is chosen makes a link of the word.
	await app.keys("mod+home");
	await app.click(await words(app, "price"), DOUBLE);
	await app.paste("https://wells.example.test/list?from=1&sort=(depth)");
	await app.keys("mod+s");
	await app.saved("docs/notes.md", NOTES.replace("price", "[price](https://wells.example.test/list?from=1&sort=(depth))") + "\nSee [[Round no.2]], [[Round no.2#Evening]] and [[docs/south/gauges]].");
	// The cursor stays above, out of sight.
	for (let turns = 0; turns < 6; turns++) await app.wheel(600, { x: 700, y: 500 });
	await app.click(await words(app, "Round no.2#Evening"));
	await app.sees(/tab "Round no\.2\.md".*\(selected\)/);
	await app.sees("Line 7, column 1");
	await app.keys("alt+left");
	await app.sees(/tab "notes\.md".*\(selected\)/);
	await app.sees("Line 3, ");
	await app.click(await words(app, "docs/south/gauges"));
	await app.sees("Gauges of the south", ".cm-editor");
}));

test("a click on a drawn formula puts the keyboard in it, whether it stands on one line or on several", inApp({ files: { "docs/flow.md": lf("# Flow", "", "$$q = v A$$", "", "So $h$ is less.", "", "$$", "h = 3", "$$", "", "End") } }, async (app) => {
	await app.open("flow.md");
	await app.until("the formulas are drawn", async () => (await app.measure<number>("document.querySelectorAll('.cm-content .katex').length")) === 3);
	for (const [n, typed, says] of [[0, "2", "$$2q = v A$$"], [0, "k ", "So $k h$ is less."], [1, "%", "$$%\nh = 3\n$$"]] as const) {
		// The keyboard is elsewhere before each.
		await app.keys("mod+shift+e");
		await app.until("it is away", async () => (await app.keyboard()) !== "the document editor");
		await app.click(await nth(app, typed === "k " ? ".cm-md-math-inline" : ".cm-md-math-block", n));
		await comesTo(app, "the document editor");
		await app.type(typed);
		await app.keys("mod+s");
		await app.saved("docs/flow.md", (text) => text.includes(says));
	}
	await app.saved("docs/flow.md", lf("# Flow", "", "$$2q = v A$$", "", "So $k h$ is less.", "", "$$%", "h = 3", "$$", "", "End"));
}));

test("a document keeps its cursor and what was typed on the way from Live to Source, to Read and back", inApp({ files: { "docs/wells.md": lf("---", "status: draft", "---", "", ...Array.from({ length: 16 }, (_, n) => `Well ${n} is **dry**.\n`), "End") } }, async (app) => {
	const wells = app.disk("docs/wells.md");
	await app.open("wells.md");
	await app.click(await words(app, "Well 12"));
	await app.keys("home");
	await app.type("a");
	await app.click("Source");
	await app.sees("Well 12 is **dry**.", ".monaco-editor");
	await app.sees("Line 29, column 2");
	await comesTo(app, "the code editor");
	await app.type("b");
	await app.keys("mod+e");
	await app.sees("Well 12 is dry.", ".cm-editor");
	await app.type("c");
	await app.click("Live");
	await app.sees("Line 29, column 3");
	await app.sees("Well 12 is dry.", ".cm-editor");
	await app.type("d");
	await app.keys("mod+s");
	await app.saved("docs/wells.md", wells.replace("Well 12", "abdWell 12"));
	// What was typed in Source is taken back in Live as well.
	await app.keys("mod+z", "mod+z", "mod+z", "mod+s");
	await app.saved("docs/wells.md", wells);
}));
