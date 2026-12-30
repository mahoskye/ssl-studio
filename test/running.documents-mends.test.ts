// What a document shows outside its own page: in the card over a link, in the comparison with git, on paper, and in the
// lists beside it. In the running app.
import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inApp, type RunningApp } from "./runningApp";

const lf = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");
const LINKS = "[aria-label='Document links inspector']";
const MATRIX = String.raw`\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`;
const FLOW = lf("# Flow", "", String.raw`The flow is $q = v \, A$, by ==the weir at [the mill](mill.md)== at noon.`, "", "$$", MATRIX, "$$", "", "- [x] Read the gauge", "- [ ] Write it down", "", "<style>.cm-line { display: none }</style><form><button>Send</button></form>");
/** A sum of several lines: one is empty, and others begin as the items of a list do. */
const SUM = (v: string) => `q = ${v} A\n+ b\n\n- c`;
const DEPTH = (v: string) => String.raw`d = ${v} \, h`;
const SHEET = (v: string) => lf("# Sheet", "", "The sum is", "$$", SUM(v), "$$", "at noon.", "", "- The depth", "  $$", `  ${DEPTH(v)}`, "", "- k", "  $$", "", "> [!note] Ice", "> $$", `> ${DEPTH(v)}`, "> $$");

/** Of what is drawn there: the formulas as they were written, the rows of the matrix, what could not be drawn, and the task boxes. */
const drawn = (app: RunningApp, where: string) =>
	app.measure<unknown[]>(`(() => { const box = document.querySelector(${JSON.stringify(where)}); const all = (what) => box ? [...box.querySelectorAll(what)] : []; return [all("annotation").map((each) => each.textContent.trim()), all("mtr").length, all(".katex-error").length, all(".task-box, [type=checkbox]").map((each) => each.matches(".checked, :checked"))]; })()`);
const shows = async (app: RunningApp, where: string, formulas: string[]) => {
	const wanted = [formulas, 2, 0, [true, false]];
	let now: unknown[] = [];
	await app.until(() => `${where} shows ${JSON.stringify(wanted)}, and not ${JSON.stringify(now)}`, async () => Bun.deepEquals((now = await drawn(app, where)), wanted));
};

test("a formula is in the card over a link and in the comparison with git what it is on the page, and a highlight round a link shows no signs", inApp({
	files: { "docs/flow.md": FLOW, "docs/sheet.md": SHEET("v"), "docs/round.md": lf("# The round", "", "See [the flow](flow.md) first.[^1]", "", String.raw`[^1]: It is $q = v \, A$, ==https://example.org/flow== says.<style>.cm-line { display: none }</style>`), "docs/mill.md": lf("# The mill") },
	git: true,
	before: (folder) => {
		writeFileSync(join(folder, "docs", "flow.md"), FLOW.replace("v \\,", "w \\,"));
		writeFileSync(join(folder, "docs", "sheet.md"), SHEET("w"));
	},
}, async (app) => {
	await app.open("round.md");
	await app.hover(".cm-md-host .cm-line [data-md-href='flow.md']");
	await shows(app, ".md-hover-card", [String.raw`q = w \, A`, MATRIX]);
	expect(await app.measure<string>("document.querySelector('.md-hover-card mark').innerText")).toBe("the weir at the mill");
	const asksOrStyles = () => app.measure<number>("document.querySelectorAll('.md-hover-card :is(style, form, form button)').length");
	expect(await asksOrStyles()).toBe(0);
	await app.hover(".cm-md-host [data-md-footnote], .cm-md-host .cm-md-footnote-ref");
	await app.until("the card of the footnote has its formula", async () => Bun.deepEquals((await drawn(app, ".md-hover-card"))[0], [String.raw`q = v \, A`]));
	expect(await app.measure<string[]>("[...document.querySelectorAll('.md-hover-card mark')].map((each) => each.innerText + ' ' + each.querySelector('a').getAttribute('href'))")).toEqual(["https://example.org/flow https://example.org/flow"]);
	expect(await asksOrStyles()).toBe(0);
	await app.open("flow.md");
	for (const view of ["Live", "Read"]) {
		await app.click(view);
		let line = "";
		await app.until(() => `${view} shows the line without signs, and not: ${line}`, async () => (line = await app.measure<string>("[...document.querySelectorAll('.cm-md-host .cm-line')].find((each) => /at noon/.test(each.innerText))?.innerText.replace(/\\s+/g, ' ') ?? ''")).endsWith("by the weir at the mill at noon."));
	}
	await app.keys("mod+alt+g");
	await app.click("flow.md docs M");
	await shows(app, ".review-rendered-pane:first-child", [String.raw`q = v \, A`, MATRIX]);
	await shows(app, ".review-rendered-pane:last-child", [String.raw`q = w \, A`, MATRIX]);
	expect(app.disk("docs/flow.md")).toBe(FLOW.replace("v \\,", "w \\,"));
	await app.click("sheet.md docs M");
	for (const [side, v] of [["first", "v"], ["last", "w"]] as const) {
		const pane = `.review-rendered-pane:${side}-child`;
		// In a list and in a callout a line has its own meaning: there the formula is on one.
		await app.until(`the formulas of ${v}`, async () => Bun.deepEquals((await drawn(app, pane))[0], [SUM(v), `${DEPTH(v)} - k`, DEPTH(v)]));
		// Each is marked as a whole and in one piece, nothing beside it is, and no line of one became an item.
		expect(await app.measure<unknown>(`(() => { const pane = document.querySelector(${JSON.stringify(pane)}); return [[...pane.querySelectorAll("ins, del")].map((each) => { const [mark, form] = [each, each.querySelector(".katex")].map((box) => box?.getBoundingClientRect()); return each.querySelectorAll(".katex").length === 1 && each.getClientRects().length === 1 && mark.top <= form.top && mark.bottom >= form.bottom && mark.left <= form.left; }), pane.querySelectorAll("li").length, pane.querySelectorAll(".katex-error").length, pane.innerText.includes("$")]; })()`)).toEqual([[true, true, true], 1, 0, false]);
	}
}));

/** Of two lines or three, with a style, a colour and a size that go on in the next line, and with a number beside it. */
const FORMS = [String.raw`q = \frac{v}{A} \\ h = 12`, String.raw`\displaystyle a \\ b`, String.raw`\color{red} m \large n \\ o \\ p`, String.raw`r \\ s \tag{1}`, String.raw`x + \textcolor{red}{y} \\`];
const LEVELS = lf("# The round", "", "See [the mill](mill.md#noon), [the levels](#levels), [above](#the-round), [[mill]] and <https://example.org/levels>.[^1]", "", ...FORMS.flatMap((form) => ["$$", form, "$$", ""]), "## Levels", "", "As [the front](round.md#the-round) says, [here](./round.md) and in [the hours](mill.md#noon) of [[round#Levels]].", "", "In metres.", "", "```c#", "var level = 12;", "```", "", "```mermaid", "flowchart LR", "  weir[Weir] --> mill[Mill]", "```", "", "[^1]: From [the list](../wells.csv).");

test("on paper a formula of two lines has two, a chart below code in c# is drawn, and a link that needs the files beside it is only its words", inApp({ files: { "docs/round.md": LEVELS, "docs/mill.md": lf("# The mill", "", "## Noon"), "wells.csv": "Well\nW-01\n" } }, async (app) => {
	await app.open("round.md");
	await app.measure("new MutationObserver((all) => all.forEach((one) => one.addedNodes.forEach((node) => node.tagName === 'IFRAME' && (window.printed = node.srcdoc)))).observe(document.body, { childList: true }), true");
	await app.command("Print");
	await app.until("it is printed", () => app.measure<boolean>("Boolean(window.printed)"));
	// As the sheet has it.
	const [links, words, forms, code, charts] = await app.measure<[string[], string, string[][], string[], number]>(`new Promise((done) => {
		const sheet = document.createElement("iframe");
		sheet.srcdoc = window.printed;
		sheet.style.width = "700px";
		sheet.onload = () => {
			const page = sheet.contentDocument;
			/** The letters of each line of a formula: one that begins below all the others is in the next. A red one says so. */
			const linesOf = (form) => {
				const lines = [];
				let bottom = -Infinity;
				for (const letter of [...form.querySelectorAll("mi")].filter((each) => !each.closest("mfrac"))) {
					const box = letter.getBoundingClientRect();
					if (box.top >= bottom - 2) lines.push("");
					bottom = Math.max(bottom, box.bottom);
					lines[lines.length - 1] += letter.textContent + (page.defaultView.getComputedStyle(letter).color === "rgb(255, 0, 0)" ? " red " : "");
				}
				return lines.map((line) => line.trim());
			};
			done([[...page.querySelectorAll("a[href]")].map((each) => each.getAttribute("href")), page.querySelector("main > p").innerText, [...page.querySelectorAll("math")].map(linesOf), [...page.querySelectorAll("pre")].map((each) => each.innerText.trim()), page.querySelectorAll("svg, img").length]);
		};
		document.body.append(sheet);
	})`);
	// Those to a heading of this document lead there, whether or not they name its file.
	expect(links).toEqual(["#levels", "#the-round", "https://example.org/levels", "#fn-1", "#the-round", "#levels", "#fnref-1"]);
	expect(words).toBe("See the mill, the levels, above, mill and https://example.org/levels.1");
	expect(forms).toEqual([["q", "h"], ["a", "b"], ["m red n red", "o red", "p red"], ["r", "s"], ["xy red"]]);
	expect([code, charts]).toEqual([["var level = 12;"], 1]);
	expect(app.disk("docs/round.md")).toBe(LEVELS);
}));

const STEPS = lf("# The steps", "", "1. ```sql", "   select stage", "   ```", "2. The weir", "", "   ```mermaid", "   graph TD", "   A --> B", "   ```", "3. ```mermaid", "   graph TD", "   C --> D", "   ```", "", "It rose.[^1]", "", "[^1]: By night.");

test("on paper the items of a list keep their code and their charts, and a note below them is a note", inApp({ files: { "docs/steps.md": STEPS } }, async (app) => {
	await app.open("steps.md");
	await app.measure("new MutationObserver((all) => all.forEach((one) => one.addedNodes.forEach((node) => node.tagName === 'IFRAME' && (window.printed = node.srcdoc)))).observe(document.body, { childList: true }), true");
	await app.command("Print");
	await app.until("it is printed", () => app.measure<boolean>("Boolean(window.printed)"));
	const page = await app.measure<[string[][], string]>(`(() => {
		const page = new DOMParser().parseFromString(window.printed, "text/html");
		const items = [...page.querySelectorAll("main > ol:not(section ol) > li, main > ol > li")];
		return [[...new Set(items)].map((item) => [item.querySelector("pre")?.textContent.trim() ?? "", String(item.querySelectorAll("figure svg").length)]), page.querySelector(".md-footnotes")?.textContent ?? ""];
	})()`);
	expect(page).toEqual([[["select stage", "0"], ["", "1"], ["", "1"]], expect.stringContaining("By night.")]);
}));

const [SKILL, NONE] = [".opencode/skills/gauge-notes/SKILL.md", "No Agent Skills"];

test("the list of links opens at what leads nowhere, and a skill whose file is gone is not said to be none while its text is open", inApp({ files: { "docs/round.md": lf("# The round", "", "See [the mill](mill.md)."), "docs/mill.md": lf("# The mill", "", "See [the round](round.md)."), [SKILL]: lf("---", "name: gauge-notes", "description: Notes of a gauge", "---", "", "Read the level first.") } }, async (app) => {
	await app.open("round.md");
	await app.click("[title^='Open Document Info panel']");
	await app.click(`${LINKS} .md-insp-sec-toggle`);
	await app.sees(/tab "Backlinks \(1\)" \(selected\)/, LINKS);
	// That one leads nowhere is known when it is saved, and the list is open by then.
	await app.click(".cm-md-host .cm-line:last-child");
	await app.toEnd();
	await app.type("And [the weir](weir.md).");
	await app.keys("mod+s");
	await app.sees(/tab "Outgoing \(2\) 1" \(selected\)/, LINKS);
	await app.sees("weir.md", LINKS);
	// Somebody chose the others: the list stays there, whatever else is found.
	await app.click(`${LINKS} [role='tab']:nth-child(1)`);
	await app.click(".cm-md-host .cm-line:last-child");
	await app.toEnd();
	await app.type(" And [the snow](snow.md).");
	await app.keys("mod+s");
	await app.sees(/tab "Outgoing \(3\) 2"/, LINKS);
	await app.sees(/tab "Backlinks \(1\)" \(selected\)/, LINKS);

	await app.command("Configure Customizations");
	await app.click(".cust-card-acts button:nth-child(2)");
	await app.click("Description");
	await app.keys("end");
	await app.type(" by hand");
	await app.open("round.md");
	rmSync(app.path(".opencode/skills/gauge-notes"), { recursive: true });
	await app.command("Configure Customizations");
	await app.sees("This file is no longer on disk. Save to put it back.");
	await app.until("no skill is listed", () => app.measure<boolean>("!document.querySelector('.cust-card')"));
	expect(await app.look()).not.toContain(NONE);
	await app.click("Close editor");
	await app.click("Discard changes");
	await app.sees(NONE);
	expect(app.there(SKILL)).toBe(false);
	// The form of a server that is being added stands in for the sentence that there is none.
	await app.click("MCP Servers 0");
	await app.sees("No MCP servers configured yet.");
	await app.click("Add MCP Server…");
	await app.sees("Save");
	expect(await app.look()).not.toContain("No MCP servers");
	await app.click("Cancel");
	await app.sees("No MCP servers configured yet.");
}));

test("the list of links stays as it is while the keyboard is in one of its rows, also when a link in the document comes to lead nowhere", inApp({ files: { "docs/round.md": lf("# The round", "", "See [the mill](mill.md) and [the weir](weir.md)."), "docs/mill.md": lf("# The mill", "", "See [the round](round.md)."), "docs/weir.md": lf("# The weir") } }, async (app) => {
	await app.open("round.md");
	await app.click("[title^='Open Document Info panel']");
	await app.click(`${LINKS} .md-insp-sec-toggle`);
	await app.sees(/tab "Backlinks \(1\)" \(selected\)/, LINKS);
	const inRow = () => app.measure<string>(`document.activeElement.closest(${JSON.stringify(`${LINKS} li`)})?.innerText ?? ""`);
	for (let n = 0; n < 12 && !(await inRow()); n++) await app.keys("tab");
	const row = await inRow();
	expect(row).toContain("mill");
	rmSync(app.path("docs/weir.md"));
	await app.sees(/tab "Outgoing \(2\) 1"/, LINKS);
	await app.sees(/tab "Backlinks \(1\)" \(selected\)/, LINKS);
	await app.until("the keyboard is in its row again", async () => (await inRow()) === row, 5000);
	await app.sees(/tab "Backlinks \(1\)" \(selected\)/, LINKS);
}));
