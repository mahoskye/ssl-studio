// The everyday tasks `write` and `save` (docs/qa/README.md), in the running app: whole lines moved, doubled, joined,
// commented and pasted, and several cursors at once, with the keys of Sublime Text (ADR 0034).
import { expect, test } from "bun:test";
import { inApp, MAC, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

/** Sublime Text's keys that are others on a Mac. */
const KEY = { up: MAC ? "ctrl+meta+up" : "ctrl+shift+up", down: MAC ? "ctrl+meta+down" : "ctrl+shift+down", sort: MAC ? "f5" : "f9", everywhere: MAC ? "ctrl+meta+g" : "alt+f3" };

const FILE = "src/Rain/Stations.ssl";
const STATIONS = [
	"/* The rain stations;",
	":PROCEDURE Names;",
	":DECLARE aNames;",
	":DECLARE sNote;",
	"",
	"\taNames := {};",
	'\taAdd(aNames, "Ridge"); sNote := "a; b";',
	'\taAdd(aNames, "Mouth");',
	'\taAdd(aNames, "Ford",',
	"\t\tsNote);",
	'\t/* aAdd(aNames, "Weir");',
	"",
	"\t:RETURN aNames;",
	":ENDPROC;",
	"",
];
const files = { ...WELLS, [FILE]: STATIONS.join("\n") };

const opened = async (app: RunningApp) => {
	await app.open("Stations.ssl");
	await app.sees("PROCEDURE Names");
};
/** Saved, the file has these lines. */
const holds = async (app: RunningApp, lines: string[]) => {
	await app.keys("mod+s");
	await app.saved(FILE, lines.join("\n"));
};

test("lines are sorted, moved, doubled, joined and deleted with one key each, and undo takes them back one by one", inApp({ files }, async (app) => {
	await opened(app);
	const [ridge, mouth] = [STATIONS[6]!, STATIONS[7]!];
	await app.goTo(7, 1);
	await app.keys("shift+down", "shift+down", KEY.sort);
	const sorted = STATIONS.with(6, mouth).with(7, ridge);
	await holds(app, sorted);
	await app.goTo(8, 4);
	await app.keys(KEY.up, KEY.up, KEY.down);
	await app.sees("Line 7, column 4.");
	await holds(app, STATIONS);
	// The cursor is in the second of the two: what is typed goes there.
	await app.keys("mod+shift+d", "home");
	await app.type("x := ");
	const doubled = STATIONS.toSpliced(7, 0, `\tx := ${ridge.trimStart()}`);
	await holds(app, doubled);
	await app.goTo(3, 2);
	await app.keys("mod+j");
	await app.goTo(7, 1);
	await app.keys("mod+shift+k");
	const joined = doubled.toSpliced(2, 2, ":DECLARE aNames; :DECLARE sNote;").toSpliced(6, 1);
	await holds(app, joined);
	await app.keys("mod+z");
	await holds(app, doubled.toSpliced(2, 2, ":DECLARE aNames; :DECLARE sNote;"));
	await app.keys("mod+z");
	await holds(app, doubled);
}));

test("a comment goes round every statement of the lines and comes off again, and none is begun on a line inside a string", inApp({ files: { ...files, "src/Rain/Snow.ssl": ':PROCEDURE Snow;\n:DECLARE sNote;\n\n\tsNote := "dry; wet\n\t\tand snow";\n\n\t:RETURN sNote;\n:ENDPROC;\n' } }, async (app) => {
	await opened(app);
	await app.goTo(8, 3);
	await app.keys("mod+/");
	await holds(app, STATIONS.with(7, '\t/* aAdd(aNames, "Mouth");'));
	await app.keys("mod+/");
	await holds(app, STATIONS);
	// From the middle of a line to the middle of another: two statements on a line, one that goes on in the next, and one that is a comment as it is.
	await app.goTo(7, 9);
	await app.keys("shift+down", "shift+down", "shift+down", "shift+down", "mod+/");
	await holds(app, STATIONS.with(6, '\t/* aAdd(aNames, "Ridge"); /* sNote := "a; /* b";').with(7, '\t/* aAdd(aNames, "Mouth");').with(8, '\t/* aAdd(aNames, "Ford",').with(10, '\t/* /* aAdd(aNames, "Weir");'));
	await app.keys("mod+/");
	await holds(app, STATIONS);
	await app.open("Snow.ssl");
	await app.sees("PROCEDURE Snow");
	await app.goTo(5, 4);
	await app.keys("mod+/");
	await app.sees("Line 5 is inside a string: a comment cannot start there. Select from the start of the statement.");
	await app.sees(/tab "Snow\.ssl" .*selected/);
	// Of a statement that goes on below, only the chosen lines are a comment: it ends with them.
	await app.open("Stations.ssl");
	await app.goTo(9, 1);
	await app.keys("shift+end", "mod+/");
	await holds(app, STATIONS.with(8, '\t/* aAdd(aNames, "Ford", ;'));
}));

test("what is typed goes to every cursor: at the next places of a word but one, at the end of each line chosen, at all places", inApp({ files }, async (app) => {
	await opened(app);
	await app.goTo(3, 12);
	await app.keys("mod+d", "mod+d", "mod+k", "mod+d");
	await app.type("aAll");
	const some = STATIONS.with(2, ":DECLARE aAll;").with(6, STATIONS[6]!.replace("aNames", "aAll"));
	await app.keys("escape", "escape");
	await holds(app, some);
	await app.goTo(8, 1);
	await app.keys("shift+down", "shift+down", "mod+shift+l");
	await app.type(" ");
	await app.keys("escape");
	await holds(app, some.with(7, `${some[7]} `).with(8, `${some[8]} `));
	await app.goTo(6, 3);
	await app.keys(KEY.everywhere);
	await app.type("aSet");
	await app.keys("escape", "escape");
	await holds(app, some.with(7, `${some[7]} `).with(8, `${some[8]} `).map((line) => line.replaceAll("aNames", "aSet")));
	expect((await app.front()).notices).toEqual([]);
}));

test("a block pasted with Paste and Indent stands at the level of its place, and a line copied whole goes above the one with the cursor", inApp({ files }, async (app) => {
	await opened(app);
	await app.goTo(8, 1);
	await app.keys("shift+down", "tab");
	await holds(app, STATIONS.with(7, `\t${STATIONS[7]}`));
	await app.keys("shift+tab");
	await holds(app, STATIONS);
	await app.goTo(4, 3);
	await app.keys("mod+c");
	await app.goTo(13, 5);
	await app.keys("mod+shift+v");
	const above = STATIONS.toSpliced(12, 0, `\t${STATIONS[3]}`);
	await holds(app, above);
	await app.goTo(12, 1);
	// Three levels in where it comes from, with an empty line, and with a line that is less far in than the first.
	await app.measure(`navigator.clipboard.writeText(${JSON.stringify("\t\t\t:IF Len(aNames) > 2;\n\t\t\t\tsNote := \"\";\n\n\t\t\t:ENDIF;")})`);
	await app.keys("mod+shift+v");
	await holds(app, above.toSpliced(11, 1, "\t:IF Len(aNames) > 2;", '\t\tsNote := "";', "", "\t:ENDIF;"));
	await app.keys("mod+z");
	await holds(app, above);
}));

test("on a Mac Cmd+G goes to the next match and Shift+Cmd+G to the one before, in a script and in a document, and Ctrl+G asks for a line everywhere", inApp({ files: { ...WELLS, "docs/round.md": "# The round\n\nThe mill first.\n\nThen the quarry, and the mill again.\n\nThe mill last.\n" }, mac: true }, async (app) => {
	const steps = async (word: string, first: number, next: number, last: number) => {
		await app.keys("meta+f");
		await app.type(word);
		await app.keys("enter", "escape");
		for (const [key, line] of [["meta+g", last], ["meta+shift+g", next], ["meta+shift+g", first], ["meta+g", next]] as const) {
			await app.keys(key);
			await app.sees(new RegExp(`Line ${line}, column \\d+`));
		}
	};
	const asksForALine = async () => {
		await app.keys("ctrl+g");
		await app.until("a line is asked for", async () => (await app.keyboard()).startsWith("combobox"));
		await app.keys("escape");
	};
	await app.open("Depths.ssl");
	await app.goTo(1);
	// Found while it is typed is the first, and Enter goes on to the next.
	await steps("DepthOf", 4, 6, 17);
	await asksForALine();
	expect(await app.measure<string[]>(`[...document.querySelectorAll("[title*='Go to a line']")].map((it) => it.title)`)).toEqual(["Go to a line (Ctrl+G in the editor)"]);
	await app.keys("meta+shift+f");
	await app.until("the keyboard is in the search box", async () => /^(textbox|search|combobox)/.test(await app.keyboard()));
	await asksForALine();
	await app.open("round.md");
	await steps("mill", 3, 5, 7);
	await asksForALine();
	// What teaches the keys names these.
	for (const [command, key] of [["Find next", "Cmd+G"], ["Find previous", "Cmd+Shift+G"], ["Go to Line/Column", "Ctrl+G"], ["View: Show Call graph", "Ctrl+Shift+G"]] as const) {
		await app.keys("meta+shift+p");
		await app.type(command);
		await app.sees(new RegExp(`option .*${command}.*${key.replaceAll("+", "\\+")}`));
		await app.keys("escape");
	}
}));

test("a line that only Enter has indented is empty in the file that is saved, and is written on where it was", inApp({ files }, async (app) => {
	const lines = STATIONS;
	const above = lines.slice(0, 6).join("\n"), below = lines.slice(6).join("\n");
	await app.open("Stations.ssl");
	await app.goTo(6, 1);
	await app.keys("end", "enter", "mod+s");
	await app.saved(FILE, `${above}\n\n${below}`);
	await app.sees(/tab "Stations\.ssl" .*selected/);
	// The cursor stands where it stood, and what is typed next is where it belongs.
	await app.sees("Line 7, column 2.");
	await app.type("sNote := 1;");
	await app.keys("mod+s");
	await app.saved(FILE, `${above}\n\tsNote := 1;\n${below}`);
	// A space that somebody typed is theirs, and what stands within a comment is left alone.
	await app.keys("enter");
	await app.type(" ");
	await app.keys("mod+s");
	await app.saved(FILE, `${above}\n\tsNote := 1;\n\t \n${below}`);
	await app.type("/* one", 40);
	await app.keys("enter", "mod+s");
	await app.until("the comment is saved", () => app.disk(FILE).includes("/* one"));
	expect(app.disk(FILE)).toBe(`${above}\n\tsNote := 1;\n\t /* one\n\t \n${below}`);
}));
