// Things that are no longer where they were a moment ago, in the running app: a file in the tree that went down as another
// opened, the matches of a search in a text that is written in, and files that were moved and are linked to.
import { expect, test } from "bun:test";
import { CTRL, inApp, RIGHT, type RunningApp } from "./runningApp";

/** As a hand does it: the first click has been answered when the second one comes. */
const BY_HAND = { count: 2, pause: 200 };
const file = (name: string) => `[role=treeitem][data-row$="${name}"]`;
const opened = (app: RunningApp, ...expected: string[]) => {
	let there = "";
	return app.until(
		() => `the tabs ${expected.join(" | ")}. There: ${there}`,
		async () => (there = (await app.measure<string[]>(`[...document.querySelectorAll(".tab[role=tab]")].map((tab) => tab.ariaLabel + (tab.ariaSelected === "true" ? ", in front" : ""))`)).join(" | ")) === expected.join(" | "),
	);
};
/** The results, as "line text" under the name of their file and of the heading they stand under. */
const results = (app: RunningApp) =>
	app.measure<string[]>(`[...document.querySelectorAll('[data-panel="search"] .tree-row')].map((row) => (row.querySelector(".search-line-num")?.textContent ?? "") + " " + row.querySelector(".search-file-name, .label").textContent.trim() + (row.querySelector(".search-line-place") ? " @ " + row.querySelector(".search-line-place").textContent : ""))`);
const lists = (app: RunningApp, ...expected: string[]) => {
	let there = "";
	return app.until(() => `the results ${expected.join(" / ")}. There: ${there}`, async () => (there = (await results(app)).join(" / ")) === expected.join(" / "));
};

test("a double click opens the file that it began on to stay, though the tree has gone down in between", inApp({
	files: Object.fromEntries(["creek", "gauge", "rain", "river", "snow"].map((name) => [`${name}.ssl`, `/* The ${name};\n`])),
}, async (app) => {
	await app.open("snow.ssl");
	await app.click(file("river.ssl"), BY_HAND);
	await opened(app, "snow.ssl", "river.ssl, in front");
	// The keyboard is in it.
	await app.type("/* Low;\n");
	await app.keys("mod+s");
	await app.saved("river.ssl", "/* Low;\n/* The river;\n");
	// Above the first file is the head of the tree, which a click folds away.
	await app.click(file("creek.ssl"), BY_HAND);
	await opened(app, "snow.ssl", "river.ssl", "creek.ssl, in front");
	expect(await app.look()).toMatch(/button "WELLS" \(expanded\)/);
	// Two clicks are not always a double click: each is for the file it is on.
	await app.click(file("rain.ssl"));
	await app.click(file("gauge.ssl"));
	const looked = ["snow.ssl", "river.ssl", "creek.ssl", "gauge.ssl, opened for a look, in front"];
	await opened(app, ...looked);
	// Nor is a later one on something else for that file.
	await app.click("WELLS", BY_HAND);
	await app.until("the tree is unfolded again", async () => /button "WELLS" \(expanded/.test(await app.look()));
	await opened(app, ...looked);
}));

test("the results of a search go along with the text that is typed above them, and what is written over is not among them", inApp({
	files: {
		"creek.ssl": "/* level;\n",
		"gauge.ssl": "/* The level;\n:DECLARE nLow;\n/* Its level again;\n/* The last level;\n",
		"wells.ssl": "/* High level;\n",
	},
}, async (app) => {
	await app.keys("mod+shift+f");
	await app.type("level");
	await lists(app, " creek.ssl", "1 /* level;", " gauge.ssl", "1 /* The level;", "3 /* Its level again;", "4 /* The last level;", " wells.ssl", "1 /* High level;");
	await app.keys("f4", "f4");
	await opened(app, "gauge.ssl, opened for a look, in front");
	await app.sees("Line 1, column 13.");
	await app.keys("home");
	await app.type("/* River;\n/* Ouse;\n");
	await lists(app, " creek.ssl", "1 /* level;", " gauge.ssl", "3 /* The level;", "5 /* Its level again;", "6 /* The last level;", " wells.ssl", "1 /* High level;");
	// F4 goes to the next one and marks it: what is typed stands in its place.
	await app.keys("f4");
	await app.sees("Line 5, column 13.");
	await app.type("stage");
	await lists(app, " creek.ssl", "1 /* level;", " gauge.ssl", "3 /* The level;", "6 /* The last level;", " wells.ssl", "1 /* High level;");
	// One click shows the place and Delete takes the row off; the line it stood for goes on moving.
	await app.click('[data-panel="search"] [data-row$="gauge.ssl:3"]');
	await app.sees("Line 3, column 13.");
	await app.keys("delete");
	await app.keys("mod+1");
	await app.toStart();
	await app.type("\n");
	await lists(app, " creek.ssl", "1 /* level;", " gauge.ssl", "7 /* The last level;", " wells.ssl", "1 /* High level;");
	// A replace in that row is made on the line where it stands now, and in nothing else.
	await app.click("Replace across files");
	await app.click("[data-replace-input]");
	await app.type("height");
	await app.hover('[data-panel="search"] [data-row$="gauge.ssl:7"]');
	await app.click('[data-panel="search"] [data-row$="gauge.ssl:7"] .search-row-act');
	// Searched again with what is not saved: the file is where it was among the others, with the row that was taken off.
	await lists(app, " creek.ssl", "1 /* level becomes height ;", " wells.ssl", "1 /* High level becomes height ;");
	await app.click("Restore 1");
	await lists(app, " creek.ssl", "1 /* level becomes height ;", " gauge.ssl", "4 /* The level becomes height ;", " wells.ssl", "1 /* High level becomes height ;");
	await app.keys("mod+1", "mod+s");
	await app.saved("gauge.ssl", "\n/* River;\n/* Ouse;\n/* The level;\n:DECLARE nLow;\n/* Its stage again;\n/* The last height;\n");
	expect([app.disk("creek.ssl"), app.disk("wells.ssl")]).toEqual(["/* level;\n", "/* High level;\n"]);
}));

test("lines that are moved, commented out and in, or deleted and brought back stay in the results, a new one has the name of its heading, and Replace all leaves none of them out", inApp({
	files: {
		"docs/rounds.md": "# Rounds\n\n## North\n\nThe level at Wye.\n\n## South\n\nA level a day.\n",
		"gauge.ssl": "/* level one;\nnLevel := 2;\n/* level three;\n/* level four;\n",
		"well.ssl": "nLevel := 7;\n",
	},
}, async (app) => {
	await app.keys("mod+shift+f");
	await app.type("level");
	const [rounds, well] = [[" rounds.md", "5 The level at Wye. @ North", "9 A level a day. @ South"], [" well.ssl", "1 nLevel := 7;"]];
	await lists(app, ...rounds, " gauge.ssl", "1 /* level one;", "2 nLevel := 2;", "3 /* level three;", "4 /* level four;", ...well);
	await app.open("gauge.ssl");
	await app.toStart();
	await app.keys("alt+down");
	await lists(app, ...rounds, " gauge.ssl", "1 nLevel := 2;", "2 /* level one;", "3 /* level three;", "4 /* level four;", ...well);
	await app.toStart();
	await app.keys("mod+/");
	await app.sees("/* nLevel := 2;", ".monaco-editor");
	await app.keys("mod+/", "end");
	await app.type("\nnFlow := nLevel;");
	await app.keys("mod+shift+k", "mod+shift+k", "mod+z");
	await lists(app, ...rounds, " gauge.ssl", "1 nLevel := 2;", "2 /* level one;", "3 /* level three;", "4 /* level four;", ...well);
	// Of all the rows only that of the line that is typed in is drawn again.
	await app.measure(`document.querySelectorAll('[data-panel="search"] .label').forEach((label) => label.childNodes.forEach((part) => (part.seen = true))), 0`);
	await app.toEnd();
	await app.keys("left");
	await app.type(" deep");
	await lists(app, ...rounds, " gauge.ssl", "1 nLevel := 2;", "2 /* level one;", "3 /* level three;", "4 /* level four; deep", ...well);
	expect(await app.measure<string[]>(`[...document.querySelectorAll('[data-panel="search"] .label')].filter((label) => ![...label.childNodes].every((part) => part.seen)).map((label) => label.textContent)`)).toEqual(["/* level four; deep"]);
	// A match that is typed anew is listed as well, with the name of its heading, and what was there keeps its own.
	await app.open("rounds.md");
	await app.toEnd();
	await app.type("\n## West\n\nNo level.");
	await lists(app, ...rounds, "13 No level. @ West", " gauge.ssl", "1 nLevel := 2;", "2 /* level one;", "3 /* level three;", "4 /* level four; deep", ...well);
	await app.click("Replace across files");
	await app.click("[data-replace-input]");
	await app.type("Stage");
	await app.keys("mod+alt+enter");
	await app.click("Replace all");
	await app.saved("well.ssl", "nStage := 7;\n");
	await app.sees("No results found");
	await app.click("Save all");
	await app.saved("gauge.ssl", "nStage := 2;\n/* Stage one;\n/* Stage three;\n/* Stage four; deep\n");
	await app.saved("docs/rounds.md", "# Rounds\n\n## North\n\nThe Stage at Wye.\n\n## South\n\nA Stage a day.\n\n## West\n\nNo Stage.");
}));

test("files that are moved together: the question is about the one that is linked to, and tabs closed together all stay on a Cancel", inApp({
	files: { "docs/wells.md": "# Wells\n\nSee [the dry ones](../src/Dry.ssl).\n", "src/Dry.ssl": "/* Dry;\n", "src/ReadingsOfTheYear.ssl": "/* Readings;\n", "past/Old.ssl": "/* Old;\n" },
}, async (app) => {
	await app.click(file("src"));
	await app.click(file("ReadingsOfTheYear.ssl"));
	await app.click(file("Dry.ssl"), CTRL);
	await app.keys("mod+x");
	await app.click(file("past"));
	await app.keys("mod+v");
	await app.sees("One link in docs/wells.md leads to Dry.ssl, which has moved.", "[role=dialog]");
	await app.click("Update it");
	await app.saved("docs/wells.md", "# Wells\n\nSee [the dry ones](../past/Dry.ssl).\n");
	expect([app.there("src/Dry.ssl"), app.disk("past/ReadingsOfTheYear.ssl")]).toEqual([false, "/* Readings;\n"]);

	// Two halves, and the keyboard is in the one that is not pointed at.
	await app.open("Old.ssl");
	await app.command("Move tab to the other group");
	await opened(app, "ReadingsOfTheYear.ssl, opened for a look, in front", "Old.ssl, in front");
	await app.click('.tab[aria-label^="ReadingsOfTheYear.ssl"]');
	await app.open("Dry.ssl");
	await app.type("\n");
	await app.click('.tab[aria-label^="Old.ssl"]');
	const closeOthers = async () => {
		await app.click('.open-editor-row[title$="ReadingsOfTheYear.ssl"]', RIGHT);
		await app.click("Close others");
		await app.sees("Dry.ssl has unsaved changes.", "[role=dialog]");
	};
	await closeOthers();
	await app.keys("escape");
	await app.seesNo("has unsaved changes.");
	await opened(app, "ReadingsOfTheYear.ssl, opened for a look", "Dry.ssl, unsaved changes, in front", "Old.ssl, in front");
	await closeOthers();
	await app.click("Discard changes");
	await opened(app, "ReadingsOfTheYear.ssl, opened for a look, in front", "Old.ssl, in front");
	expect(app.disk("past/Dry.ssl")).toBe("/* Dry;\n");
}));
