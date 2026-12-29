// A machine whose system has no file watch left, in the running app (test/runningHost.ts makes it so): it is said once, the
// reason stands in Output, and what another program changed meanwhile is there when the window is come back to.
import { expect, test } from "bun:test";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { inApp, type RunningApp } from "./runningApp";
import { DEPTHS } from "./runningProject";

const SNOW = "/*\n * Procedure: SnowLine\n * How high the snow begins;\n:PROCEDURE SnowLine;\n\t:RETURN 1450;\n:ENDPROC;\n";
/** The window is come back to, as after a look at another program. */
const comesBack = (app: RunningApp) => app.measure("window.dispatchEvent(new Event('focus'))");

test("where the system watches no file it is said once with its reason in Output, and what changed is there when the window is come back to", inApp({ files: { "src/Depths.ssl": DEPTHS, "src/Dry.ssl": ":RETURN 1;\n", "src/Old.ssl": ":RETURN 1;\n" }, env: { SSL_STUDIO_NO_WATCHES: "1" } }, async (app) => {
	const NOTICE = /What other programs change in “[^”]+” may show late: the system does not watch all of it\. It is looked for each time you come back to this window\. Output says why\./;
	await app.sees(NOTICE);
	await app.command("Show Output");
	await app.sees(/Not every change in .+ is told of by the system: no file watch is left\. How many one user may have is set by fs\.inotify\.max_user_watches\./);

	// Of a script that is closed the language server knows only what it is told.
	await app.open("src/Dry.ssl");
	writeFileSync(app.path("src/Snow.ssl"), SNOW);
	writeFileSync(app.path("src/Dry.ssl"), ":RETURN 2;\n");
	rmSync(app.path("src/Old.ssl"));
	mkdirSync(app.path("wells"));
	await app.sees("1 | :RETURN 1;");
	for (let times = 0; times < 3; times++) await comesBack(app);
	await app.sees("1 | :RETURN 2;");
	await app.sees("wells", "[data-panel=explorer]");
	await app.sees("Snow.ssl", "[data-panel=explorer]");
	await app.seesNo("Old.ssl", "[data-panel=explorer]");
	await app.keys("mod+t");
	await app.type("SnowLine");
	await app.sees(/SnowLine.*Snow\.ssl/s, "[role=dialog]");
	await app.keys("escape");

	expect((await app.measure<string>("document.body.innerText")).split("Not every change in").length - 1).toBe(1);
}));

/** The project folder is moved away, and another one put in its place. */
const replaced = (put: Record<string, string>) => inApp({ files: { "src/Lake.ssl": SNOW.replaceAll("SnowLine", "LakeLevel"), "src/Dry.ssl": ":RETURN 1;\n", "src/Wet.ssl": ":RETURN 1;\n" } }, async (app) => {
	const search = async (name: string) => {
		await app.keys("mod+t");
		await app.type(name);
	};
	const gone = (name: string) => app.sees(`${name}, no longer on disk`);
	await app.open("src/Wet.ssl");
	await app.open("src/Dry.ssl");
	await search("LakeLevel");
	await app.sees(/LakeLevel.*Lake\.ssl/s, "[role=dialog]");
	await app.keys("escape");
	renameSync(app.folder, `${app.folder}-away`);
	mkdirSync(app.folder);
	for (const [path, text] of Object.entries(put)) {
		mkdirSync(dirname(app.path(path)), { recursive: true });
		writeFileSync(app.path(path), text);
	}
	await comesBack(app);
	await app.seesNo("Lake.ssl", "[data-panel=explorer]");
	await search("LakeLevel");
	await app.sees("No symbols, headings, or tagged documents match.", "[role=dialog]");
	await app.keys("escape");
	await gone("Wet.ssl");
	if (!("src/Dry.ssl" in put)) return gone("Dry.ssl");
	await app.sees("1 | :RETURN 2;");
	await app.sees("Snow.ssl", "[data-panel=explorer]");
	await search("SnowLine");
	await app.sees(/SnowLine.*Snow\.ssl/s, "[role=dialog]");
});

test("a project folder in whose place another program puts another one is shown as it is now: tabs, Explorer and the search for symbols", replaced({ "src/Dry.ssl": ":RETURN 2;\n", "src/Snow.ssl": SNOW }));

test("a project folder in whose place another program puts an empty one is shown as it is now: tabs, Explorer and the search for symbols", replaced({}));
