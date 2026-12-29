// Where one is in a long document, on the way from one view of it to another and back. In the running app: how high a
// table, a picture or a line is that is not drawn yet is only guessed there.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { inApp, MAC, type RunningApp } from "./runningApp";

const OUTLINE = "[aria-label='Outline of this document']";
const picture = (height: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="${height}"><rect width="300" height="${height}" fill="#69c"/></svg>`;

/** A river with a gauge at each bend. Every line that says something has a number of its own, one more than the last. */
const RIVER = (() => {
	let last = 0;
	const no = () => `no. ${++last}`;
	const bend = (n: number): string[] => [
		`## Bend ${no()}`, "",
		`The gauge here (${no()}) is read at noon${n % 3 ? ", and whoever has the round that day writes the figure down and goes on along the river to the next one, whatever the weather is, and says so in the list" : ""}.`, "",
		...(n % 4 === 0 ? [`| Level | Hour ${no()} |`, "| ---: | --- |", ...Array.from({ length: 3 + (n % 7) * 2 }, (_, row) => `| ${row % 2 ? "" : row * 3} | ${no()} |`), ""] : []),
		...(n % 4 === 1 ? [`![The staff](pictures/${n % 8 === 1 ? "high" : "low"}.svg)`, "", `The staff in spring, ${no()}.`, ""] : []),
		...(n % 4 === 2 ? [`> [!note] Ice ${no()}`, `> The staff is under ice, ${no()}.`, `> - look from the bridge, ${no()}`, `> - take the long pole, ${no()}`, ""] : []),
		...(n % 4 === 3 ? ["```sql", `SELECT LEVEL -- ${no()}`, `FROM READINGS -- ${no()}`, `ORDER BY HOUR -- ${no()}`, "```", ""] : []),
		`Home from there, ${no()}.`, "",
	];
	return ["# The river", "", ...Array.from({ length: 34 }, (_, n) => bend(n)).flat()].join("\n") + "\n";
})();
const LINES = RIVER.split("\n");
const numberIn = (line: string) => Number(/no\. (\d+)/.exec(line)?.[1] ?? 0);

type Top = { no: number; down: number };
/** What is at the top of the drawn page: its number, and how far below the edge it begins. */
const topOfPage = (app: RunningApp) =>
	app.measure<Top | null>(`(() => {
		const page = document.querySelector(".cm-md-host");
		const edge = page?.getBoundingClientRect().top;
		const all = [...(page?.querySelectorAll(".cm-line, tr, .cm-md-callout li, .cm-md-callout p") ?? [])].map((row) => ({ no: Number(/no\\. (\\d+)/.exec(row.textContent)?.[1]), box: row.getBoundingClientRect() }));
		const first = all.filter(({ no, box }) => no && box.bottom > edge + 6).sort((a, b) => a.box.top - b.box.top)[0];
		return first ? { no: first.no, down: first.box.top - edge } : null;
	})()`);
/** The number of the first line in sight in the source, or of the next one that has one. `front` is how many lines of front matter stand above the river. */
const topOfSource = async (app: RunningApp, front = 0) => {
	const line = await app.measure<number>(`(() => {
		const code = document.querySelector(".monaco-editor");
		const edge = code?.getBoundingClientRect().top;
		return Math.min(...[...(code?.querySelectorAll(".margin-view-overlays > div") ?? [])].filter((row) => row.getBoundingClientRect().bottom > edge + 6).map((row) => Number(row.textContent) || Infinity));
	})()`);
	return LINES.slice(Math.max(0, line - 1 - front)).map(numberIn).find(Boolean) ?? 0;
};
const still = (app: RunningApp) => app.until("the page is still", () => app.measure<boolean>("new Promise((said) => { const page = document.querySelector('.cm-md-host'), at = page?.scrollTop, high = page?.scrollHeight; setTimeout(() => said(!!page && page.scrollTop === at && page.scrollHeight === high), 250); })"));

const thereAndBack = (view: string) =>
	inApp({ files: { "docs/river.md": RIVER, "docs/other.md": "# Other\n", "docs/pictures/high.svg": picture(420), "docs/pictures/low.svg": picture(90) } }, async (app) => {
		await app.open("other.md");
		await app.open("river.md");
		await app.sees("(no. 2)");
		await app.click(view);
		let left: Top = { no: 0, down: 0 };
		let now: Top | null = null;
		const asLeft = (when: string) =>
			app.until(
				() => `${when} the top of the page is as it was left, ${JSON.stringify(left)}: ${JSON.stringify(now)}`,
				async () => (now = await topOfPage(app))?.no === left.no && Math.abs(now!.down - left.down) < 4,
				5000,
			);
		const toSource = async (when: string) => {
			let no = 0;
			await app.click("Source");
			await app.until(
				() => `${when} the source has the line at its top that the page had, ${left.no}: ${no}`,
				async () => (await app.measure<boolean>("!document.querySelector('.cm-md-host')")) && Math.abs((no = await topOfSource(app)) - left.no) < 2,
				5000,
			);
		};
		for (let time = 1; time <= 10; time++) {
			// To another place now and then: into a table, a callout, a high picture or a line, wherever that is on this machine.
			const by = { 1: 2600, 4: 1733, 7: 1911, 9: -900 }[time];
			if (by) {
				await app.wheel(by, ".cm-md-host");
				await still(app);
				left = (await topOfPage(app))!;
			}
			await toSource(`time ${time},`);
			await app.click(view);
			await asLeft(`time ${time},`);
		}
		expect(left.no).toBeGreaterThan(40);
		// Behind another tab too.
		await app.keys("ctrl+tab");
		await app.sees("Other", ".cm-md-host");
		await app.keys("ctrl+tab");
		await asLeft("from another tab");
		expect(app.disk("docs/river.md")).toBe(RIVER);
	});

test("the line at the top of a long document stays there, ten times from Live to the source and back", thereAndBack("Live"));
test("the line at the top of a long document stays there, ten times from Read to the source and back", thereAndBack("Read"));

test("a line that was scrolled to in the source is at the top of the page, and so is the front of a document that has not been scrolled", inApp({ files: { "docs/river.md": `---\nstatus: draft\nticket: WL-7\n---\n${RIVER}`, "docs/pictures/high.svg": picture(420), "docs/pictures/low.svg": picture(90) } }, async (app) => {
	const page = () => app.measure<number>("document.querySelector('.cm-md-host')?.scrollTop ?? -1");
	await app.open("river.md");
	await app.sees("(no. 2)");
	for (const by of [0, 14]) {
		if (by) await app.wheel(by, ".cm-md-host");
		await still(app);
		await app.click("Source");
		await app.until("the source is shown", () => app.measure<boolean>("!document.querySelector('.cm-md-host') && !!document.querySelector('.monaco-editor .view-line')"));
		await app.click("Live");
		await app.until(`the page is scrolled by ${by}`, async () => Math.abs((await page()) - by) < 2, 4000);
	}
	await app.click("Source");
	await app.until("the source is shown", () => app.measure<boolean>("!!document.querySelector('.monaco-editor .view-line')"));
	/** The line at the top of the source and how much of it is above the edge: a line can be cut there. */
	const place = () => app.measure<{ line: number; down: number }>(`(() => {
		const code = document.querySelector(".monaco-editor"), edge = code.getBoundingClientRect().top;
		const rows = [...code.querySelectorAll(".margin-view-overlays > div")].map((row) => ({ line: Number(row.textContent), box: row.getBoundingClientRect() })).filter(({ box }) => box.bottom > edge + 6);
		const { line, box } = rows.sort((a, b) => a.box.top - b.box.top)[0] ?? { line: 0, box: { top: 0 } };
		return { line, down: box.top - edge };
	})()`);
	let line = await topOfSource(app, 4);
	for (const [down, view] of [[0.3, "Read"], [0.6, "Live"], [0.2, "Read"]] as [number, string][]) {
		// By a press on the small picture of the file beside it: a turn of the wheel is a few lines.
		await app.click(await app.measure<{ x: number; y: number }>(`(() => { const map = document.querySelector(".monaco-editor .minimap").getBoundingClientRect(); return { x: map.left + 20, y: map.top + map.height * ${down} }; })()`));
		const before = line;
		await app.until("the source is scrolled", async () => Math.abs((line = await topOfSource(app, 4)) - before) > 9);
		const [left, back] = [await place(), { line: 0, down: 0 }];
		await app.click(view);
		let now: Top | null = null;
		await app.until(() => `${view} has ${line} at its top: ${JSON.stringify(now)}`, async () => Math.abs(((now = await topOfPage(app))?.no ?? -9) - line) < 2, 5000);
		await app.click("Source");
		await app.until(
			() => `the source is as it was left, ${JSON.stringify(left)}: ${JSON.stringify(back)}`,
			async () => (await app.measure<boolean>("!document.querySelector('.cm-md-host') && !!document.querySelector('.monaco-editor .view-line')")) && Object.assign(back, await place()).line === left.line && Math.abs(back.down - left.down) < 4,
			5000,
		);
	}
}));

const cursorLine = async (app: RunningApp) => Number(/Line (\d+), column/.exec(await app.look(".statusbar"))?.[1]);
/** The place of a line in the page, by the words in it, and its number in the text. `nth` of those that are whole in sight. */
const lineInSight = (app: RunningApp, words: string, nth: number) =>
	app.measure<{ x: number; y: number; text: string } | null>(`(() => {
		const drawn = document.querySelector(".cm-md-host");
		const page = (drawn ?? document.querySelector(".monaco-editor .lines-content").parentElement).getBoundingClientRect();
		const all = [...document.querySelectorAll(drawn ? ".cm-md-host .cm-line" : ".monaco-editor .view-line")].map((line) => ({ text: line.textContent.replace(/\\u00a0/g, " "), box: line.getBoundingClientRect() }));
		const found = all.filter(({ text, box }) => text.includes(${JSON.stringify(words)}) && box.top > page.top + 8 && box.bottom < page.bottom - 8).sort((a, b) => a.box.top - b.box.top).at(${nth});
		return found ? { x: found.box.left + 30, y: (found.box.top + found.box.bottom) / 2, text: found.text } : null;
	})()`);

test("the cursor goes along to a line that was clicked in one view, though nobody scrolled there, and what is typed stands in that line", inApp({ files: { "docs/river.md": RIVER, "docs/pictures/high.svg": picture(420), "docs/pictures/low.svg": picture(90) } }, async (app) => {
	await app.open("river.md");
	await app.sees("(no. 2)");
	await app.wheel(2600, ".cm-md-host");
	await still(app);
	// Once there and back: the cursor is out of sight, at the front.
	for (const view of ["Source", "Live"]) {
		await app.click(view);
		await app.until(`${view} is shown`, () => app.measure<boolean>(`!!document.querySelector(".cm-md-host .cm-line") === ${view === "Live"} && !!document.querySelector(".cm-md-host .cm-line, .monaco-editor .view-line")`));
	}
	await still(app);
	let last = 0;
	for (const [n, view] of ["Live", "Source", "Read", "Source", "Live", "Read", "Source", "Live"].entries()) {
		await app.click(view);
		await app.until(`${view} is shown`, () => app.measure<boolean>(`!!document.querySelector(".cm-md-host") === ${view !== "Source"} && !!document.querySelector(".cm-md-host .cm-line, .monaco-editor .view-line")`));
		// A document that is only read shows no cursor: the next view says where it was clicked.
		if (last && view !== "Read") {
			let line = 0;
			await app.until(() => `${view} has the cursor in line ${last}, time ${n}: ${line}`, async () => (line = await cursorLine(app)) === last, 5000);
		}
		// Another line than before, now one at the top and now one at the bottom.
		const at = (await lineInSight(app, "Home from there", n % 2 ? 0 : -1))!;
		last = LINES.findIndex((line) => line === at.text) + 1;
		await app.click(at);
		if (view !== "Read") await app.until(`line ${last} was clicked in ${view}`, async () => (await cursorLine(app)) === last);
	}
	for (const view of ["Source", "Live"]) {
		await app.click(view);
		await app.until(`${view} has the cursor in line ${last}`, async () => (await cursorLine(app)) === last && (await app.measure<boolean>(`!!document.querySelector(".cm-md-host .cm-line") === ${view === "Live"}`)));
	}
	// To another place of the same line.
	await app.keys("end");
	await app.click("Source");
	await app.until("the source is shown", () => app.measure<boolean>("!document.querySelector('.cm-md-host') && !!document.querySelector('.monaco-editor .view-line')"));
	await app.type(" Late.");
	await app.keys("mod+s");
	await app.saved("docs/river.md", LINES.map((line, n) => (n === last - 1 ? `${line} Late.` : line)).join("\n"));
}));

const STAFFS = ["# The staffs", "", ...Array.from({ length: 50 }, (_, n) => [`Before no. ${n + 1}.`, ""]).flat(), ...["", "a", "b"].flatMap((q) => [`![The staff](pictures/high.svg${q && `?${q}`})`, ""]), ...Array.from({ length: 60 }, (_, n) => [`After no. ${n + 1}.`, ""]).flat(), "## The mill", "", ...Array.from({ length: 40 }, (_, n) => [`Home no. ${n + 1}.`, ""]).flat()].join("\n");

test("a cursor that was in sight stays in sight where high pictures are drawn above it, and what is done right after the switch is not taken back", inApp({ files: { "docs/staffs.md": STAFFS, "docs/pictures/high.svg": picture(420) } }, async (app) => {
	const inSource = () => app.until("the source is shown", () => app.measure<boolean>("!document.querySelector('.cm-md-host') && !!document.querySelector('.monaco-editor .view-line')"));
	/** The first line in sight in the source, by its number beside it. */
	const first = () => app.measure<number>(`(() => { const edge = document.querySelector(".monaco-editor").getBoundingClientRect().top; return Math.min(...[...document.querySelectorAll(".monaco-editor .margin-view-overlays > div")].filter((row) => row.getBoundingClientRect().bottom > edge + 6).map((row) => Number(row.textContent) || Infinity)); })()`);
	const mill = STAFFS.split("\n").indexOf("## The mill") + 1;
	await app.open("staffs.md");
	await app.sees("Before no. 1.");
	await app.click("Source");
	await inSource();
	await app.keys("ctrl+g");
	await app.type("104");
	await app.keys("enter");
	// The pictures are three lines here, and three screens of the page.
	const after = (await lineInSight(app, "After no. 4.", 0))!;
	expect(after).not.toBeNull();
	await app.click(after);
	await app.click("Live");
	await app.until("the line with the cursor is in sight, below the pictures", async () => (await lineInSight(app, "After no. 4.", 0)) !== null, 5000);
	await still(app);
	expect(await lineInSight(app, "After no. 4.", 0)).not.toBeNull();
	expect(await cursorLine(app)).toBe(STAFFS.split("\n").indexOf("After no. 4.") + 1);

	// A key that scrolls, at once: a page further down is where it stays. On a Mac the one that takes the cursor along.
	await app.click("Source");
	await inSource();
	const from = await first();
	await app.keys(MAC ? "pagedown" : "alt+pagedown");
	const frames = () => app.measure("new Promise((done) => { let frames = 5; const next = () => (frames-- ? requestAnimationFrame(next) : done(true)); next(); })");
	await app.until("a page further down", async () => (await first()) > from + 10, 4000);
	await frames();
	expect(await first()).toBeGreaterThan(from + 10);

	// The heading that the cursor is at already, gone to again.
	await app.click(`${OUTLINE} [title^='H2: The mill']`);
	await app.until("the heading is in sight", async () => (await lineInSight(app, "## The mill", 0)) !== null);
	expect(await cursorLine(app)).toBe(mill);
	await app.click("Live");
	await still(app);
	await app.wheel(-3000, ".cm-md-host");
	await still(app);
	await app.click("Source");
	await inSource();
	expect(await lineInSight(app, "## The mill", 0)).toBeNull();
	await app.click(`${OUTLINE} [title^='H2: The mill']`);
	await app.until("the heading is in sight again", async () => (await lineInSight(app, "## The mill", 0)) !== null, 4000);
	await frames();
	expect(await lineInSight(app, "## The mill", 0)).not.toBeNull();
	expect(await cursorLine(app)).toBe(mill);
	expect(app.disk("docs/staffs.md")).toBe(STAFFS);
}));

/** Stations, with a day of rain above them that is one long line, or without it. */
const rain = (...days: string[]) => ["# The rain", "", ...days.flatMap((day) => [day, ""]), ...Array.from({ length: 90 }, (_, n) => [`Station no. ${n + 1}.`, ""]).flat()].join("\n");
const DAY = Array.from({ length: 420 }, (_, n) => (n % 5 ? "rain" : `hour${n}`)).join(" ");

/** The first station in sight, on the page or in the source. */
const firstStation = (app: RunningApp) =>
	app.measure<number>(`(() => {
		const page = document.querySelector(".cm-md-host") ?? document.querySelector(".monaco-editor");
		const edge = page.getBoundingClientRect().top + 6;
		return Math.min(...[...page.querySelectorAll(".cm-line, .view-line")].filter((line) => line.getBoundingClientRect().bottom > edge).map((line) => Number(/no\\.\\s(\\d+)/.exec(line.textContent)?.[1] ?? Infinity)));
	})()`);
/** Opens the stations, and goes down until so many are above the page: how many rows a long line takes is the font's. */
const amongStations = async (app: RunningApp, above: number) => {
	await app.open("rain.md");
	await app.sees("Station no. 1.");
	await app.until(`${above} stations are above the page`, async () => {
		if ((await firstStation(app)) > above) return true;
		await app.wheel(300, ".cm-md-host");
		return false;
	});
	await still(app);
	return firstStation(app);
};
const beginsAt = async (app: RunningApp, view: string, station: number) => {
	let now = 0;
	await app.click(view);
	await app.until(() => `${view} begins at station ${station}: ${now}`, async () => (await app.measure<boolean>(`!!document.querySelector(".cm-md-host") === ${view === "Live"}`)) && (now = await firstStation(app)) === station);
};
/** Another program writes the file. Another station is at the top then, as nothing scrolls. */
const writtenOver = async (app: RunningApp, text: string) => {
	const before = await firstStation(app);
	writeFileSync(app.path("docs/rain.md"), text);
	await app.until("another station is at the top", async () => Math.abs((await firstStation(app)) - before) > 4);
	return firstStation(app);
};

test("where another program takes a long line out above the page, the line at the top stays there, and the source begins at it", inApp({ files: { "docs/rain.md": rain(DAY) } }, async (app) => {
	const station = await amongStations(app, 5);
	await beginsAt(app, "Source", station);
	// From a key on nothing holds the page.
	await app.keys("escape");
	await beginsAt(app, "Live", station);
	await app.keys("escape");
	await still(app);
	const height = () => app.measure<number>(`document.querySelector(".cm-md-host").scrollHeight`);
	const before = await height();
	writeFileSync(app.path("docs/rain.md"), rain());
	await app.until("the long line is gone", async () => (await height()) < before - 100);
	await still(app);
	expect(await firstStation(app)).toBe(station);
	await beginsAt(app, "Source", station);
	expect(app.disk("docs/rain.md")).toBe(rain());
}));

test("where another program puts a long line in above what the source shows, Live begins at what is at its top by then", inApp({ files: { "docs/rain.md": rain() } }, async (app) => {
	// So many that the long line does not reach into the page: with a part of it at the top any place in it looks like the right one.
	await beginsAt(app, "Source", await amongStations(app, 30));
	await app.keys("escape");
	const station = await writtenOver(app, rain(DAY));
	expect(station).toBeGreaterThan(5);
	await beginsAt(app, "Live", station);
	expect(app.disk("docs/rain.md")).toBe(rain(DAY));
}));
