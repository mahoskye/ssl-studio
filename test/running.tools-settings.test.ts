// Settings in the running app: changed for oneself, for one folder and back again, as a form and as JSON, themes, shortcuts
// and the style profile, each with what the file then says and what it does in the editor.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inApp, MAC, type RunningApp } from "./runningApp";
import { DEPTHS, WELLS } from "./runningProject";

const LONG = `/* ${"The level of the river at the gauge. ".repeat(12)};\n:PROCEDURE Level;\n:RETURN 1;\n:ENDPROC;\n`;
const TWO = { files: { ...WELLS, "src/Wells/Long.ssl": LONG }, beside: { gauges: { "src/Rivers/Level.ssl": LONG } } };
const own = (app: RunningApp) => join(app.base, "home", ".config", "ssl-studio", "settings.json");
const ofFolder = (app: RunningApp, name: string) => join(app.base, "work", name, ".ssl-studio", "settings.json");
const says = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "(it is not there)");
const written = (app: RunningApp, file: string, text: string) => {
	let now = "";
	return app.until(() => `the settings are\n${text}\nThey are\n${now}`, () => (now = says(file)) === text);
};
const search = async (app: RunningApp, words: string) => {
	await app.click("Search settings");
	await app.keys("mod+a");
	await app.type(words);
};
/** Whether a line of the script in front goes on below itself. */
const wraps = async (app: RunningApp) => /^ {5} \| /m.test(await app.look(".monaco-editor"));

test("a setting that is searched for is changed for oneself, for one folder alone and back again, and each file has just that", inApp({ ...TWO, settings: { minimap: false, "of.another.version": { a: [1] } } }, async (app) => {
	await app.keys("mod+,");
	await app.until("the search box has the keyboard", async () => (await app.keyboard()) === 'textbox "Search settings"');
	await app.type("nothing like it");
	await app.sees("No settings match “nothing like it”.");
	await search(app, "font size");
	await app.seesNo("Word wrap");
	await app.click("Font size");
	await app.keys("mod+a");
	await app.type("41");
	await app.keys("tab");
	await written(app, own(app), '{\n  "minimap": false,\n  "of.another.version": {\n    "a": [\n      1\n    ]\n  },\n  "fontSize": 40\n}\n');
	await app.sees('number "Font size" (= "40")');
	await app.sees('tab "User 2" (selected)');

	await app.click("Folder");
	await app.choose("Target workspace folder", "gauges");
	await search(app, "word wrap");
	await app.click("Word wrap");
	await written(app, ofFolder(app, "gauges"), '{\n  "wordWrap": true\n}\n');
	await app.sees("Modified in Folder");
	await app.click("User 2");
	await app.sees("Also modified in Folder");
	await app.sees('checkbox "Word wrap" (off)');
	expect(existsSync(ofFolder(app, "wells"))).toBe(false);
	await app.open("Level.ssl");
	await app.sees("The level of the river");
	await app.until("the line of the one folder is wrapped", () => wraps(app));
	expect(await app.measure("getComputedStyle(document.querySelector('.view-line')).fontSize")).toBe("40px");
	await app.open("Long.ssl");
	await app.sees(/tab "Long.ssl".*selected/);
	await app.sees("The level of the river");
	await app.until("that of the other is not", async () => !(await wraps(app)));

	await app.keys("mod+,");
	await search(app, "@modified");
	await app.sees("Minimap");
	await app.click("Reset Font size");
	await app.click("Reset Minimap");
	await written(app, own(app), '{\n  "of.another.version": {\n    "a": [\n      1\n    ]\n  }\n}\n');
	await app.sees("No settings match “@modified”.");
	expect((await app.front()).notices).toEqual([]);
}));

test("settings written as JSON are kept back while they are broken, and a program or a server is not written into a project's file", inApp({ ...TWO, settings: { wordWrap: true, minimap: false } }, async (app) => {
	await app.keys("mod+,");
	await app.click("JSON");
	await app.click("User settings.json");
	await app.keys("mod+a");
	await app.type('{\n  "wordWrap": true\n  "fontSize": 17\n}\n');
	await app.sees("Line 3, column 3: A comma or } is expected here.");
	await app.keys("mod+s");
	expect(says(own(app))).toBe('{"wordWrap":true,"minimap":false}');
	await app.keys("mod+a");
	await app.type('{\n  "wordWrap": true,\n  "fontSize": 17\n}\n');
	await app.keys("mod+s");
	await app.sees("Saved User settings.json.");
	expect(says(own(app))).toBe('{\n  "wordWrap": true,\n  "fontSize": 17\n}\n');

	await app.click("Folder");
	await app.choose("Target workspace folder", "gauges");
	await app.sees("gauges");
	await app.click("Folder settings.json");
	await app.keys("mod+a");
	await app.type('{ "lspPath": "./server", "agentServerUrl": "http://127.0.0.1:9", "fontSize": 15 }');
	await app.keys("mod+s");
	await app.sees("Ignored user-only security keys: lspPath, agentServerUrl.");
	expect(says(ofFolder(app, "gauges"))).toBe('{\n  "fontSize": 15\n}\n');
}));

test("a theme that is chosen colours the window and the editor at once and the next morning, and System goes with the system again", inApp({ files: WELLS }, async (app) => {
	/** How light the ground is of the window and of the editor, 0 to 255. */
	const light = async () => (await app.measure<string[]>("[document.body, document.querySelector('.monaco-editor')].map((el) => el && getComputedStyle(el).backgroundColor)")).map((colour) => Number(/\d+/.exec(colour ?? "")?.[0]));
	const is = (name: string, fits: (window: number, editor: number) => boolean) => {
		let now: number[] = [];
		return app.until(() => `${name}. The window is ${now[0]} and the editor ${now[1]}`, async () => fits(...((now = await light()) as [number, number])));
	};
	const theme = async (name: string) => {
		await app.keys("mod+,");
		await search(app, "theme");
		await app.click(name);
		await app.open("Depths.ssl");
		await app.sees("Depths of the water");
	};
	await app.open("Depths.ssl");
	await is("both are light", (window, editor) => window > 200 && editor > 200);
	await theme("Obsidian");
	await is("both are dark", (window, editor) => window < 60 && editor < 60);
	await theme("Split Warm");
	const split = await light();
	expect(split).not.toEqual([split[0]!, split[0]!]);
	await app.again();
	await app.open("Depths.ssl");
	await is("they are as they were left", (window, editor) => window === split[0] && editor === split[1]);
	await theme("System");
	await is("both are light again", (window, editor) => window > 200 && editor > 200);
	await app.theme("dark");
	await is("both went dark with the system", (window, editor) => window < 60 && editor < 60);
}));

/** Presses the keys on the last line of the first procedure, and saves. */
const keyed = async (app: RunningApp, keys: string) => {
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await app.goTo(11);
	await app.keys(keys, "mod+s");
};
const COMMENTED = DEPTHS.replace(":ENDPROC;\n\n:PROCEDURE IsDry", "/* :ENDPROC;\n\n:PROCEDURE IsDry");

test("a shortcut that is set works at once and the next morning, says whose it was, and the one before it is let go", inApp({ files: WELLS }, async (app) => {
	await app.keys("mod+,");
	await search(app, "toggle line comment");
	await app.click("Set shortcut for Toggle line comment");
	await app.keys("mod+b");
	await app.sees(/is the shortcut for “View: Toggle Primary Side Bar Visibility”\. Use it for “Toggle line comment” while you edit text\?/, "[role=dialog]");
	await app.keys("escape");
	expect(existsSync(own(app))).toBe(false);
	await app.click("Set shortcut for Toggle line comment");
	await app.keys("mod+b", "enter");
	await app.sees(/Code Editor\nUser\n/);
	await keyed(app, "mod+b");
	await app.saved("src/Wells/Depths.ssl", COMMENTED);
	// Where no text is edited it goes on as the side panel's.
	await app.click("Explorer");
	await app.sees('button "Side panel" {Show');
	await app.keys("mod+b");
	await app.sees('button "Side panel" {Hide');
	await app.again();
	await keyed(app, "mod+/");
	expect(app.disk("src/Wells/Depths.ssl")).toBe(COMMENTED);
	await app.keys("mod+b", "mod+s");
	await app.saved("src/Wells/Depths.ssl", DEPTHS);
}));

test("on a Mac a key with Ctrl and Cmd held is recorded for the code editor and works there, and for the window it is refused in words that are true", inApp({ files: WELLS, mac: true }, async (app) => {
	const REFUSED = "Only a shortcut of the code editor can be held with both Ctrl and Cmd. Leave one of the two out.";
	await app.keys("mod+,");
	await search(app, "go to file");
	await app.click("Set shortcut for Go to file…");
	for (const press of ["ctrl+meta+shift+k", "ctrl+meta+up"]) {
		await app.keys(press);
		await app.sees(REFUSED);
	}
	// It goes on listening, and a letter with Ctrl alone is refused for a reason of its own.
	await app.keys("ctrl+w");
	await app.sees("On macOS, bare Ctrl+letter shortcuts are reserved for system text navigation.");
	await app.seesNo(REFUSED);
	await app.keys("escape");
	await search(app, "toggle line comment");
	await app.click("Set shortcut for Toggle line comment");
	await app.keys("ctrl+meta+up");
	await app.sees("Cmd+Ctrl+Up is the editor's key for “Move line up”. Use it for “Toggle line comment” instead?", "[role=dialog]");
	await app.keys("enter");
	await app.sees(/Code Editor\nUser\n/);
	await keyed(app, "ctrl+meta+up");
	await app.saved("src/Wells/Depths.ssl", COMMENTED);
}));

test("a key that another command of the same kind has is taken from it only after a question that names both", inApp({ files: WELLS }, async (app) => {
	const asks = async (command: string, key: string, question: RegExp) => {
		await search(app, command);
		await app.click(`Set shortcut for ${command}`);
		await app.keys(key);
		await app.sees(question, "[role=dialog]");
	};
	await app.keys("mod+,");
	// Two of the window, and two of the code editor.
	const history = ["View: Show History", "mod+shift+e", /is the shortcut for “View: Show Explorer”\. Use it for “View: Show History” instead\?/] as const;
	await asks(...history);
	await app.keys("escape");
	expect(existsSync(own(app))).toBe(false);
	await asks("Toggle line comment", "alt+down", /is the editor's key for “Move line down”\. Use it for “Toggle line comment” instead\?/);
	await app.keys("escape");
	expect(existsSync(own(app))).toBe(false);
	await asks(...history);
	await app.keys("enter");
	await written(app, own(app), '{\n  "keys": {\n    "ctrl+shift+e": "history"\n  }\n}\n');
	await app.keys("mod+shift+e");
	await app.sees('button "History" {History: local snapshots and Git commits (');
	await app.sees(/button "Explorer"$/m);
}));

const MOD = MAC ? "meta" : "ctrl";
const OWN_KEYS = { fontSize: 15, editorKeys: { [`${MOD}+/`]: "", [`${MOD}+b`]: "editor.action.commentLine" }, keys: { [`${MOD}+shift+e`]: "" }, markdownKeys: { [`${MOD}+i`]: "" } };

test("Reset All Defaults gives the shortcuts back after a question, and leaves the other settings", inApp({ files: WELLS, settings: OWN_KEYS }, async (app) => {
	await app.keys("mod+,");
	await search(app, "toggle line comment");
	await app.click("Reset All Defaults");
	await app.keys("escape");
	expect(JSON.parse(says(own(app)))).toEqual(OWN_KEYS);
	await app.click("Reset All Defaults");
	await app.sees("Reset all customized Global, Code Editor, and Markdown shortcuts back to defaults?");
	// The question opens on "Cancel": it throws something away.
	await app.click("Reset shortcuts");
	await written(app, own(app), '{\n  "fontSize": 15\n}\n');
	await keyed(app, "mod+/");
	await app.saved("src/Wells/Depths.ssl", COMMENTED);
}));

test("a style profile that is set for the project alone is what Format does there, and one's own stays as it was", inApp({ ...TWO, settings: { ssl: { format: { indentSize: 8 } } } }, async (app) => {
	// On a busy machine the language server is late to hear what its question for the settings of a folder is answered with.
	await app.measure(`(() => {
		const send = WebSocket.prototype.send;
		WebSocket.prototype.send = function (said) {
			return /"result.*"keywordCase\\\\":\\\\"lower/.test(said) ? void setTimeout(() => send.call(this, said), 900) : send.call(this, said);
		};
	})()`);
	await app.keys("mod+,");
	await app.click("Style Profile");
	await app.choose("Whose profile this is", "For a folder");
	await app.sees("gauges", "[role=dialog]");
	await app.choose("Target workspace folder", "gauges");
	await app.choose("Indent with", "space");
	await app.click("Indent size (spaces)");
	await app.keys("mod+a");
	await app.type("3");
	await app.keys("tab");
	await written(app, ofFolder(app, "gauges"), '{\n  "ssl": {\n    "format": {\n      "indentStyle": "space",\n      "indentSize": 3\n    }\n  }\n}\n');
	// The sample is laid out by it, by the language server.
	await app.until("the sample has three spaces", () => app.measure<boolean>("/\\n\\s{3}:DECLARE\\saRows/.test(document.querySelector('section[aria-label=Preview] pre').innerText)"));
	await app.choose("SQL keyword case", "lower");
	await app.sees("select SAMPLE_ID", "section[aria-label=Preview]");
	await app.click("Done");
	await app.open("Level.ssl");
	await app.sees("The level of the river");
	await app.keys("mod+shift+i", "mod+s");
	await app.until("Format went by it", () => /^ {3}:RETURN 1;$/m.test(readFileSync(join(app.base, "work", "gauges", "src", "Rivers", "Level.ssl"), "utf8")));
	await app.open("Long.ssl");
	await app.sees(/tab "Long.ssl".*selected/);
	await app.keys("mod+shift+i", "mod+s");
	await app.saved("src/Wells/Long.ssl", (text) => /^\t:RETURN 1;$/m.test(text));
	expect(says(own(app))).toBe('{"ssl":{"format":{"indentSize":8}}}');

	await app.keys("mod+,");
	await app.click("Style Profile");
	await app.choose("Whose profile this is", "For a folder");
	await app.choose("Target workspace folder", "gauges");
	await app.click("Clear gauges's overrides");
	await app.sees("this cannot be undone");
	await app.click("Clear overrides");
	await app.until("the folder has none any more", () => !says(ofFolder(app, "gauges")).includes("format"));
}));

const SPARE = ":PROCEDURE Level;\n:DECLARE nSpare;\n:RETURN 1;\n:ENDPROC;\n";
const profile = (ssl: object) => JSON.stringify({ ssl });

test("two folders with two house styles are each checked and formatted by their own, whichever is in front", inApp({
	files: { ...WELLS, "src/Wells/Spare.ssl": SPARE, ".ssl-studio/settings.json": profile({ format: { indentStyle: "space", indentSize: 2 }, diagnostics: { unusedVariables: true } }) },
	beside: { gauges: { "src/Rivers/Extra.ssl": SPARE, ".ssl-studio/settings.json": profile({ format: { indentStyle: "space", indentSize: 5 }, diagnostics: { undeclaredVariables: true, unusedVariables: false } }) } },
}, async (app) => {
	const PROBLEMS = "[role=listbox][aria-label^='Problems in']";
	const extra = join(app.base, "work", "gauges", "src", "Rivers", "Extra.ssl");
	await app.open("Spare.ssl");
	await app.sees("(Spare.ssl): 1 note");
	await app.open("Extra.ssl");
	await app.sees(/tab "Extra.ssl".*selected/);
	await app.keys("mod+shift+i", "mod+s");
	await app.until("it has five spaces", () => /^ {5}:RETURN 1;$/m.test(readFileSync(extra, "utf8")));
	// What its own folder asks for is found in it. What only the first folder asks for is not: it says no to that.
	await app.goTo(3);
	await app.keys("end", "enter");
	await app.type("nSpare := nNowhere;");
	await app.sees(/nNowhere/, PROBLEMS);
	expect(await app.look("[role=listbox][aria-label='Problems in Extra.ssl']")).not.toContain("unused_variable");
	await app.open("Spare.ssl");
	await app.sees(/tab "Spare.ssl".*selected/);
	await app.keys("mod+shift+i", "mod+s");
	await app.saved("src/Wells/Spare.ssl", (text) => /^ {2}:RETURN 1;$/m.test(text));
}));

const SKILL = `---\nname: read-a-level\ndescription: Reads a level # in metres\nlicense: MIT\nmetadata:\n  - rivers\n---\n\n# Read a level\n\n1. Look at the gauge: twice.\n`;

test("a skill made in Customizations is the file that it says, one that was there keeps what the form does not show, and Delete asks", inApp({ files: { ...WELLS, ".opencode/skills/read-a-level/SKILL.md": SKILL }, git: true }, async (app) => {
	const press = async (name: string) => app.click(new RegExp(`\\[(\\d+)\\] button "${name}"`).exec((await app.look()).split("Filter customizations")[1]!)![1]!);
	await app.keys("mod+,");
	await app.click("Customizations");
	await app.sees('button "Skills 1"');
	await press("Edit");
	await app.click("Description (when to use)");
	await app.keys("mod+a");
	await app.type('Reads "the" level: twice');
	await press("Save");
	await app.sees("Saved customization file.");
	await app.saved(".opencode/skills/read-a-level/SKILL.md", SKILL.replace("Reads a level # in metres", String.raw`"Reads \"the\" level: twice"`));
	await press("New Skill…");
	await app.sees("Where should the new skill be saved?", "[role=dialog]");
	await app.keys("enter");
	await app.sees("Skill name", "[role=dialog]");
	await app.keys("mod+a");
	await app.type("Read a gauge");
	await app.keys("enter");
	await app.sees("Created skill “Read a gauge” in .opencode/.");
	await app.sees('button "Skills 2"');
	expect(app.disk(".opencode/skills/read-a-gauge/SKILL.md")).toStartWith("---\nname: read-a-gauge\ndescription: ");
	expect(app.git("status", "--porcelain", "-uall")).toBe(" M .opencode/skills/read-a-level/SKILL.md\n?? .opencode/skills/read-a-gauge/SKILL.md");

	await press("Delete skill read-a-gauge");
	await app.sees("Delete “read-a-gauge”? This removes the file from disk and cannot be undone.", "[role=dialog]");
	expect(app.there(".opencode/skills/read-a-gauge/SKILL.md")).toBe(true);
	await app.click("Delete");
	await app.sees("Deleted “read-a-gauge”.");
	await app.sees('button "Skills 1"');
	expect(app.git("status", "--porcelain", "-uall")).toBe(" M .opencode/skills/read-a-level/SKILL.md");
}));
