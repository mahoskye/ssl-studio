// What a document shows, on the page and in what is made of it: its text after a look at the source, the heading that is
// current, the words of its links, and the page and the clipboard it is taken away in. In the running app.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { Browser } from "../tools/workday/browser";
import { inApp, type RunningApp } from "./runningApp";

const lf = (...lines: string[]) => lines.join("\n") + "\n";
const OUTLINE = "[aria-label='Outline of this document']";
const LINKS = "[aria-label='Document links inspector']";

/** How many lines of text are in sight, and how high the highest stretch of the page is that shows none. */
const inSight = (app: RunningApp) =>
	app.measure<{ lines: number; empty: number }>(`(() => {
		const page = document.querySelector(".cm-md-host").getBoundingClientRect();
		const lines = [...document.querySelectorAll(".cm-md-host .cm-line")].map((line) => ({ text: line.textContent, box: line.getBoundingClientRect() }));
		const seen = lines.filter(({ text, box }) => text.trim() && box.bottom > page.top && box.top < page.bottom);
		const ends = [page.top, ...seen.flatMap(({ box }) => [box.top, box.bottom]), page.bottom];
		return { lines: seen.length, empty: Math.max(...ends.flatMap((at, n) => (n % 2 ? [at - ends[n - 1]] : []))) };
	})()`);

const LONG = lf("# The river", "", ...Array.from({ length: 120 }, (_, n) => `Gauge ${n} is read at noon by whoever has the round that day${n % 7 ? ", who writes the figure down and goes on along the river to the next one, whatever the weather" : ""}.\n`), "Home.");

test("back from the source a long document has its text all over the page, wherever it was scrolled to", inApp({ files: { "docs/river.md": LONG } }, async (app) => {
	await app.open("river.md");
	await app.sees("Gauge 0 is read");
	for (const [n, by] of [2600, 900, -1500, 1800, -700, 2100, 900, -2400, 1300, 500].entries()) {
		await app.wheel(by, ".cm-md-host");
		// The cursor there too, now and then: where it is, Live goes.
		if (n === 3 || n === 7) await app.click({ x: 700, y: 420 });
		await app.click("Source");
		await app.until("the source is shown", () => app.measure<boolean>("!document.querySelector('.cm-md-host') && !!document.querySelector('.monaco-editor .view-line')"));
		await app.click(n % 2 ? "Live" : "Read");
		let now = { lines: 0, empty: 0 };
		await app.until(
			() => `text all over the page, time ${n + 1}: ${JSON.stringify(now)}`,
			async () => (await app.measure<boolean>("!!document.querySelector('.cm-md-host .cm-line')")) && (now = await inSight(app)).lines > 7 && now.empty < 90,
			4000,
		);
	}
	expect(app.disk("docs/river.md")).toBe(LONG);
}));

const ROUND = lf("# The round", "", "Before.", "", "## Noon", "", "At twelve.", "", "## Night", "", "Late.", "", "### Frost", "", "Cold.", "", ...Array.from({ length: 9 }, (_, n) => `## Gauge ${n}\n\nRead by eye.\n`), "## Home", "", "Done.");

test("the heading that was gone to stays the current one until somebody scrolls or puts the cursor elsewhere", inApp({ files: { "docs/round.md": ROUND } }, async (app) => {
	const current = async (heading: string) => app.until(`"${heading}" is the current heading`, async () => (await app.look(OUTLINE)).split("\n").filter((row) => /Current section/.test(row)).map((row) => /"(.*) Current section"/.exec(row)?.[1]).join() === heading);
	/** The page glides, and what stands at its top changes on the way: the heading once it has come to rest. */
	const still = async (heading: string) => {
		await app.until("the page is still", () => app.measure<boolean>("new Promise((said) => { const page = document.querySelector('.cm-md-host'), at = page?.scrollTop; setTimeout(() => said(!!page && page.scrollTop === at), 120); })"));
		await current(heading);
	};
	const go = (heading: string) => app.click(`${OUTLINE} [title^='${heading}']`);
	await app.open("round.md");
	await app.keys("mod+n", "ctrl+pageup");
	await current("The round");
	await app.click("Source");
	await app.click("[title^='Hide the bottom panel']");
	for (const view of ["Read", "Live"]) {
		await app.click(view);
		for (const [row, heading] of [...(view === "Live" ? [["H2: Gauge 7", "Gauge 7"], ["H3: Frost", "Frost"]] : []), ["H2: Home", "Home"]] as [string, string][]) {
			await go(row);
			await current(heading);
			await still(heading);
		}
		// Elsewhere and back nobody has scrolled: in another tab, in the source, and in the other view.
		await app.keys("ctrl+pagedown");
		await app.until("another tab is in front", () => app.measure<boolean>("!document.querySelector('.cm-md-host')"));
		await app.keys("ctrl+pageup");
		await still("Home");
		await app.click("Source");
		await app.until("the source is shown", () => app.measure<boolean>("!!document.querySelector('.monaco-editor .view-line')"));
		for (const next of [view, view === "Live" ? "Read" : "Live", view]) {
			await app.click(next);
			await still("Home");
		}
		// By the wheel, and by the page's own scroll bar. A browser without a window has none: this is what it tells the page of one.
		if (view === "Read") await app.wheel(-3000, ".cm-md-host");
		else await app.measure("(() => { const page = document.querySelector('.cm-md-host'); page.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); page.scrollTop = 0; })()");
		await still("The round");
	}
	await app.click("Live");
	await go("H2: Home");
	await current("Home");
	await app.keys("up", "up");
	await current("Gauge 8");
	// The cursor is where it was left when the document has been read, and the keys that move the page are a scroll.
	await app.keys("home", "right", "right");
	for (const view of ["Read", "Live", "Read"]) {
		await app.click(view);
		await still("Gauge 8");
	}
	// By itself: with Ctrl a browser on a Mac goes nowhere.
	await app.keys("home");
	await still("The round");
	await app.click("Live");
	await app.type("!");
	await app.keys("mod+s");
	await app.saved("docs/round.md", ROUND.replace(/(Gauge 8\n\nRe)/, "$1!"));
}));

/** The page a document was exported to, as somebody sees it who has got the file and nothing else. */
async function asAReader<T>(app: RunningApp, file: string, look: (reader: Browser, asked: string[]) => Promise<T>): Promise<T> {
	const asked: string[] = [];
	const reader = await Browser.open(`file://${join(app.base, "downloads", file)}`, mkdtempSync(join(app.base, "reader-")), { width: 900, height: 700 }, (method, params) => method === "Network.requestWillBeSent" && asked.push(params.request.url));
	try {
		for (const from = Date.now(); Date.now() - from < 20_000 && !(await reader.evaluate<boolean>("location.protocol === 'file:' && document.readyState === 'complete'").catch(() => false)); ) await Bun.sleep(50);
		await reader.settle();
		return await look(reader, asked);
	} finally {
		reader.close();
	}
}

const FLOW = lf("# Flow", "", "The speed is $v = \\frac{1}{n} R^{2/3} \\sqrt{S}$ at *each* gauge.", "", "$$", "Q = \\sum_{i=1}^{n} v_i d_i", "$$", "", "$$ A = \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix} $$", "", "> [!note] Dry", "> $$", "> D = \\begin{cases} 1 \\\\ 0 \\end{cases} \\, a*b*c", "> $$", "", "So it is $a*b*c \\, d$ a day.", "", "| Well | Depth | Dug |", "| :-- | --: | :-: |", "| W-01, at the mill | 12.5 | by hand, a long time ago |", "| W-02 | 8 | no |", "", "See [the *old* list](other.md#at-noon), [below](#flow), [the web](https://wells.example.test/a) and [the keeper](mailto:sam@example.test).[^1]", "", "[^1]: A note.");

test("an exported page draws its formulas and columns by itself, and a link that is copied out of a document leads somewhere or is only its words", inApp({ files: { "docs/flow.md": FLOW, "docs/other.md": lf("# Other", "", "## At noon") } }, async (app) => {
	await app.open("flow.md");
	// The app draws them as the page does, in a line and in a box: what stands in a formula is no Markdown.
	await app.until("the formula in the line, and the two rows of the one in the callout", () => app.measure<boolean>(`[...document.querySelectorAll(".cm-md-host .cm-line")].some((line) => line.textContent.startsWith("So it is") && line.querySelector(".katex")) && document.querySelectorAll(".cm-md-callout .katex mtr").length === 2 && !document.querySelector(".cm-md-callout em")`));
	// The words of a column that is aligned to the right end at one place, those of its head as well.
	await app.until("one right edge", () => app.measure<boolean>(`(() => {
		const edges = [...document.querySelectorAll(".cm-md-host tr > :is(th, td):nth-child(2)")].map((cell) => { const words = document.createRange(); words.selectNodeContents(cell.querySelector(".cm-tbl-cell-view") ?? cell); return words.getBoundingClientRect().right; });
		return edges.length > 2 && Math.max(...edges) - Math.min(...edges) < 2;
	})()`));
	await app.command("Export standalone HTML");
	await app.until("it says so", async () => (await app.front()).notices.join() === "Exported flow.html to this browser's downloads.");
	await asAReader(app, "flow.html", async (reader, asked) => {
		// Where each part of a formula stands: over, under, or raised beside another one, and the root's sign before what is in it.
		expect(
			await reader.evaluate<unknown>(`(() => {
				const box = (of, n) => (n === undefined ? document.querySelector(of) : document.querySelector(of).children[n]).getBoundingClientRect();
				const [line, sum] = document.querySelectorAll("math");
				// By its middle and its size: the boxes of a font for formulas, as Windows has one, reach far over and under the letters.
				const [letter, raised] = ["msup > :first-child", "msup > :last-child mn"].map((of) => { const { top, bottom } = box(of); return { middle: (top + bottom) / 2, size: parseFloat(getComputedStyle(document.querySelector(of)).fontSize) }; });
				return {
					words: line.closest("p").innerText.normalize("NFKC").replace(/\\s+/g, ""),
					over: box("mfrac", 0).bottom <= box("mfrac", 1).top + 2,
					raised: raised.middle < letter.middle - 1 && raised.size < letter.size,
					rooted: box("msqrt", 0).left > box("msqrt").left + 4,
					limits: box("munderover", 2).bottom < box("munderover", 1).top - 8,
					ofItsOwn: Math.abs(sum.querySelector("mrow").getBoundingClientRect().left + sum.querySelector("mrow").getBoundingClientRect().right - innerWidth) < 60 && sum.getBoundingClientRect().top > line.getBoundingClientRect().bottom,
				};
			})()`),
		).toEqual({ words: "Thespeedisv=1nR2/3Sateachgauge.", over: true, raised: true, rooted: true, limits: true, ofItsOwn: true });
		expect(await reader.evaluate<unknown>(`({
			written: [...document.querySelectorAll("annotation")].map((tex) => tex.textContent),
			rows: [...document.querySelectorAll("mtable")].map((table) => { const rows = [...table.querySelectorAll("mtr")]; return rows.map((row, n) => (n && row.getBoundingClientRect().top < rows[n - 1].getBoundingClientRect().bottom - 2 ? "beside " : "") + row.textContent); }),
		})`)).toEqual({
			written: ["v = \\frac{1}{n} R^{2/3} \\sqrt{S}", "Q = \\sum_{i=1}^{n} v_i d_i", "A = \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}", "D = \\begin{cases} 1 \\\\ 0 \\end{cases} \\, a*b*c", "a*b*c \\, d"],
			rows: [["12", "34"], ["1", "0"]],
		});
		// Of each cell, heads as well: how far its words are from its left edge, against how far they are from its right one.
		expect(
			await reader.evaluate<string[]>(`[...document.querySelectorAll("th, td")].map((cell) => {
				const words = document.createRange();
				words.selectNodeContents(cell);
				const [at, room] = [words.getBoundingClientRect(), cell.getBoundingClientRect()];
				const [before, after] = [at.left - room.left, room.right - at.right];
				return Math.abs(before - after) < 3 ? "centre" : before < after ? "left" : "right";
			})`),
		).toEqual(["left", "right", "centre", "left", "right", "centre", "left", "right", "centre"]);
		expect(asked.filter((url) => !url.startsWith("file:") && !url.startsWith("data:"))).toEqual([]);
	});
	await app.click("[title^='Open Document Info panel']");
	await app.click("Copy or export this document");
	await app.click("Copy as rich HTML");
	await app.until("it is copied", async () => (await app.front()).notices.includes("Copied rich HTML to clipboard."));
	const copied = await app.measure<string>(`navigator.clipboard.read().then(([all]) => all.getType("text/html")).then((html) => html.text())`);
	expect(copied).toContain('<p>See the <em>old</em> list, below, <a href="https://wells.example.test/a">the web</a> and <a href="mailto:sam@example.test">the keeper</a>.');
	expect(copied.match(/<a |127\.0\.0\.1|↩/g)).toEqual(["<a ", "<a "]);
	expect([...copied.matchAll(/<t[hd] style="[^"]*text-align:(\w+);/g)].map(([, side]) => side)).toEqual(["left", "right", "center", "left", "right", "center", "left", "right", "center"]);
	expect(app.disk("docs/flow.md")).toBe(FLOW);
}));

const LISTS = lf("# Lists", "", "Read [the **old**, ~~last~~ and \\[first\\] `list` of ==2025==](other.md#at-noon) and **then** go.", "", "Of WL-7 and #rain: [WL-7 in #snow](other.md).", "", "At [![A gauge|60](gauge.png)](other.md#at-noon) it is read.", "", "> [!note] See [the **new** one](other.md#at-noon)", "> It is short.");
const TICKET = lf("---", "ticket: WL-7", "title: The snow courses", "status: open", "---", "", "# WL-7: The snow courses");
const PICTURE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("the marks within the words of a link are not shown, in Live and in Read, until the cursor is in the link", inApp({ files: { "docs/lists.md": LISTS, "docs/other.md": lf("# Other", "", "## At noon"), "docs/gauge.png": PICTURE, "docs/tickets/WL-7.md": TICKET } }, async (app) => {
	/** The line as it is shown, and which of its words are bold, struck through and lit up. */
	const line = () => app.measure<string[]>(`(() => {
		const line = [...document.querySelectorAll(".cm-md-host .cm-line")].find((each) => each.textContent.startsWith("Read"));
		const styled = (holds) => { const found = []; const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT); while (walk.nextNode()) for (let up = walk.currentNode.parentElement; up !== line; up = up.parentElement) if (holds(getComputedStyle(up))) { found.push(walk.currentNode.data); break; } return found.join("|"); };
		return [line.innerText, styled((of) => Number(of.fontWeight) >= 600), styled((of) => of.textDecorationLine.includes("line-through")), styled((of) => /mono/i.test(of.fontFamily)).split("|").filter((each) => /\\w/.test(each) && !/\\./.test(each)).join()];
	})()`);
	const shows = async (view: string, wanted: string[]) => {
		let now: string[] = [];
		await app.until(() => `${view}: ${JSON.stringify(now)}`, async () => Bun.deepEquals((now = await line()), wanted));
	};
	const clean = ["Read the old, last and [first] list of 2025 and then go.", "old|then", "last", "list"];
	await app.open("lists.md");
	await shows("Live", clean);
	await app.click("Read");
	await shows("Read", clean);
	await app.click("Live");
	await app.toStart();
	await app.keys("down", "down", ...Array.from({ length: 9 }, () => "right"));
	await shows("the cursor in the link", ["Read [the **old**, ~~last~~ and \\[first\\] `list` of ==2025==](other.md#at-noon) and then go.", "**|old|**|then", "~~|last|~~", "list"]);
	// In a wide font the line takes two rows, and End goes to the end of the row first.
	await app.keys("end", "end");
	await shows("the cursor behind it", clean);
	// A ticket and a tag are pressed for themselves, and in the words of a link for the link.
	const others = () => app.measure<string>("[...document.querySelectorAll('.cm-md-host .cm-line [data-md-ticket], .cm-md-host .cm-line [data-md-tag]')].map((each) => each.textContent).join()");
	await app.until("one ticket and one tag", async () => (await others()) === "WL-7,#rain");
	// A picture that is a link leads there, and is no picture to be looked at.
	const leads = async (what: string) => {
		await app.click(what);
		await app.until(`${what} leads to the other document`, async () => /tab "other\.md"[^\n]*selected/.test(await app.look()));
		expect((await app.front()).dialogs).toEqual([]);
		await app.keys("mod+w");
		await app.until("the lists are in front again", async () => /tab "lists\.md"[^\n]*selected/.test(await app.look()));
	};
	const PICTURED = ".cm-md-host .cm-line [data-md-href='other.md#at-noon'] .cm-md-image-frame img";
	for (const view of ["Live", "Read"]) {
		await app.click(view);
		await app.until("the picture is drawn, and no sign beside it", () => app.measure<boolean>(`(() => { const img = document.querySelector("${PICTURED}"); return !!img?.naturalWidth && img.closest(".cm-line").innerText.replace(/\\s+/g, " ") === "At it is read."; })()`));
		await leads(PICTURED);
	}
	// The title of a callout, which is a box in Live.
	const TITLE = ".cm-md-callout-title";
	await app.until("the title is drawn", () => app.measure<boolean>(`(() => { const title = document.querySelector("${TITLE}"); return title.innerText === "See the new one" && title.querySelector("a strong")?.textContent === "new" && getComputedStyle(title.querySelector("a")).color === getComputedStyle(document.querySelector(".cm-line .cm-md-link")).color; })()`));
	// The mouse rests on the picture still, and what that leads to is shown over it by now, or in a moment: right over the title.
	await app.hover({ x: 700, y: 700 });
	await app.until("nothing is shown over the page", () => app.measure<boolean>("!document.querySelector('.md-hover-card')"));
	await app.hover(`${TITLE} a`);
	await app.until("what the link leads to is shown over it", () => app.measure<boolean>("!!document.querySelector('.md-hover-card')?.textContent.includes('At noon')"));
	await leads(`${TITLE} a`);
	expect(app.disk("docs/lists.md")).toBe(LISTS);
}));

const ROUND_LINKS = lf("# River round", "", "[one](old/wells.md), [two](old/snow.md) and [three](old/rain.md)", "", "> [!note] Steps", "> Read it.");

test("the keyboard goes on to the next link of the list when one is mended, and to the callout when its kind is changed", inApp({ files: { "docs/round.md": ROUND_LINKS, "docs/wells.md": lf("# Wells"), "docs/snow.md": lf("# Snow"), "docs/rain.md": lf("# Rain"), "docs/day.md": lf("# Day", "", "The river round is long."), "docs/week.md": lf("# Week", "", "After the river round.") } }, async (app) => {
	const comesTo = async (what: string) => {
		let now = "";
		await app.until(() => `the keyboard at ${what}, and not at ${now}`, async () => (now = await app.keyboard()) === what);
	};
	const press = (title: string) => app.click(`[title='${title}']`);
	await app.open("round.md");
	await app.click("[title^='Open Links inspector']");
	await app.sees(/tab "Outgoing \(3\) 3"/, LINKS);
	await app.click(`${LINKS} [role='tab']:nth-child(2)`);
	// By the file that each leads to, the broken ones first: rain, snow, wells, and what is mended goes to the end.
	await press("Update broken link to rain.md");
	await comesTo('button "old/snow.md"');
	await app.keys("mod+s");
	await app.saved("docs/round.md", ROUND_LINKS.replace("old/rain", "rain"));
	// The file is read anew, and the list drawn anew.
	await comesTo('button "old/snow.md"');
	await press("Update broken link to wells.md");
	await comesTo('button "rain.md"');
	await app.click("Unlinked (2)");
	await press('Convert "round" into a [[wikilink]] in day.md');
	await app.saved("docs/day.md", lf("# Day", "", "The river [[round]] is long."));
	await comesTo('button "week.md"');
	await press('Convert "round" into a [[wikilink]] in week.md');
	await comesTo('tab "Unlinked (0)"');
	await press("Type: Note — click to change");
	await app.click("Warning");
	await app.until("the keyboard at the callout's button", () => app.measure<boolean>("document.activeElement.title === 'Type: Warning — click to change'"), 3000);
	await app.keys("mod+s");
	await app.saved("docs/round.md", ROUND_LINKS.replace("old/rain", "rain").replace("old/wells", "wells").replace("[!note]", "[!warning]"));
}));
