// Replace over files, in the running app, when another program writes in one of them meanwhile.
import { expect, test } from "bun:test";
import { inApp } from "./runningApp";

test("a file that another program wrote in while Replace asked is left as it is and named, and the others are replaced in, each word in its own case", inApp({
	files: { "Levels.ssl": "/* Gauge one;\r\n/* two;\r\nGAUGE := gauge;\r\n", "v1.2 Rain.ssl": "/* gauge a;\n/* gauge b;\n", "docs/Snow.md": "Gauge\n" },
}, async (app) => {
	await app.keys("mod+shift+h");
	await app.type("gauge");
	await app.click("Replace");
	await app.type("meter");
	await app.click("Preserve Case");
	await app.sees("6 results in 3 files");
	await app.sees("GAUGE becomes METER := gauge becomes meter ;");
	await app.click("Replace all");
	await app.sees("Replace 6 matches of “gauge” in 3 files with “meter”?");
	const theirs = "/* first;\n/* gauge a;\n/* gauge b;\n";
	await Bun.write(app.path("v1.2 Rain.ssl"), theirs);
	await app.keys("enter");
	await app.sees("Not replaced in v1.2 Rain.ssl: it has changed since the search. Search again to replace in it.");
	await app.sees("Replaced 4 matches in 2 files.");
	expect(["Levels.ssl", "docs/Snow.md", "v1.2 Rain.ssl"].map((path) => app.disk(path))).toEqual(["/* Meter one;\r\n/* two;\r\nMETER := meter;\r\n", "Meter\n", theirs]);
	// It is searched again by itself: what is listed now is what stands there, and one file of it is replaced in.
	await app.sees("2 results in 1 file");
	await app.sees("3 /* gauge becomes meter b;");
	await app.click("Replace all");
	await app.keys("enter");
	await app.saved("v1.2 Rain.ssl", theirs.replaceAll("gauge", "meter"));
	await app.sees("No results");
}));
