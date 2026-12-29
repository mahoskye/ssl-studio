// What the tests in the running app have found in git and the tools (docs/qa/README.md, the tasks `commit`, `find` and
// `close`), each asked for a whole way: the words over a conflict, the rows of Source control, text in Settings that is
// not saved, what goes along with a question, the findings of one rule in Problems, and the names of tabs.
import { expect, test } from "bun:test";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inApp, RIGHT, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

/** From now on, what the page does after a wait of its own comes seconds later still, as on a machine that has much to do; or no longer. */
const slow = (app: RunningApp, on = true) => app.measure(`(() => { const wait = (window.waitAsEver ??= window.setTimeout); window.setTimeout = ${on ? "(run, ms, ...rest) => wait(run, ms >= 200 ? ms + 5000 : ms, ...rest)" : "wait"}; })()`);

const CONFLICTS = ["/* Rain;", "<<<<<<< HEAD", "=======", "/* The pass;", ">>>>>>> snow", "<<<<<<< HEAD", "/* The mill;", "/* The weir;", "=======", "/* The quarry;", ">>>>>>> snow", "/* Between;", "<<<<<<< HEAD", "/* Here;", "=======", "/* There;", ">>>>>>> snow", "/* Dry;"].map((line) => `${line}\r\n`).join("");

/** Two conflicts, and the same file after another program has settled the first of them by hand, line for line. */
const [SNOW, SNOW_SETTLED] = [["<<<<<<< HEAD", "=======", ">>>>>>> snow"], ["/* As agreed;", "/* On Monday;", "/* By all;"]].map(([a, b, c]) => `/* Snow;\n${a}\n/* Ridge;\n${b}\n/* Pass;\n${c}\n/* Between;\n<<<<<<< HEAD\n/* Here;\n=======\n/* There;\n>>>>>>> snow\n`) as [string, string];

/** The words over the conflicts in sight, from the top: where to press them. */
const wordsIn = (app: RunningApp) => (says: string) => app.measure<{ x: number; y: number }[]>(`[...document.querySelectorAll(".codelens-decoration > *")].filter((each) => each.textContent === ${JSON.stringify(says)} && getComputedStyle(each.parentElement).visibility !== "hidden").map((each) => each.getBoundingClientRect()).map((box) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 })).sort((a, b) => a.y - b.y)`);
const textIn = (app: RunningApp) => async () => (await app.look(".monaco-editor")).split("\n").slice(1).map((line) => line.replace(/^ *\d+ \| /, "").replace(/  (what is here|what comes in)$/, "")).join("\n").trim();

test("the words over a conflict work as soon as they are seen, also at once after the one above it was settled", inApp({ files: { ...WELLS, "src/Rain.ssl": CONFLICTS } }, async (app) => {
	const [words, text] = [wordsIn(app), textIn(app)];
	await app.open("Rain.ssl");
	await app.until("there are words over all three", async () => (await words("Accept both")).length === 3);
	await slow(app);
	await app.click((await words("Accept current"))[0]!);
	// Nothing was there on that side: the next conflict is where the first one was, with words of its own.
	expect(await text()).toBe("/* Rain;\n<<<<<<< HEAD\n/* The mill;\n/* The weir;\n=======\n/* The quarry;\n>>>>>>> snow\n/* Between;\n<<<<<<< HEAD\n/* Here;\n=======\n/* There;\n>>>>>>> snow\n/* Dry;");
	expect((await words("Accept current")).length).toBe(2);
	await app.click((await words("Accept incoming"))[1]!);
	expect(await text()).toBe("/* Rain;\n<<<<<<< HEAD\n/* The mill;\n/* The weir;\n=======\n/* The quarry;\n>>>>>>> snow\n/* Between;\n/* There;\n/* Dry;");
	// Taken back, it is in conflict again.
	await slow(app, false);
	await app.keys("mod+z");
	await app.until("there are words over both again", async () => (await words("Accept both")).length === 2);
}));

test("the words over a conflict are there as soon as its file is come back to", inApp({ files: { ...WELLS, "src/Rain.ssl": CONFLICTS } }, async (app) => {
	const words = wordsIn(app);
	await app.open("Rain.ssl");
	await app.until("there are words over all three", async () => (await words("Accept both")).length === 3);
	await app.open("Weekly.ssl");
	// They are there before the editor has asked for them anew.
	await slow(app);
	await app.open("Rain.ssl");
	const back = await words("Accept both");
	expect(back.length).toBe(3);
	await app.click(back[2]!);
	await app.keys("mod+s");
	await app.saved("src/Rain.ssl", CONFLICTS.replace(/(<<<<<<< HEAD\r\n)(\/\* Here;\r\n)=======\r\n(\/\* There;\r\n)>>>>>>> snow\r\n/, "$2$3"));
}));

test("the words over a conflict that another program has settled meanwhile take no side of the next one, nor does the button of the mouse that opens a menu", inApp({ files: { ...WELLS, "src/Snow.ssl": SNOW } }, async (app) => {
	const [words, text] = [wordsIn(app), textIn(app)];
	await app.open("Snow.ssl");
	await app.until("there are words over both", async () => (await words("Accept both")).length === 2);
	await app.open("Weekly.ssl");
	await app.sees("Other project files: 3 errors");
	writeFileSync(app.path("src/Snow.ssl"), SNOW_SETTLED);
	await app.sees("Other project files: 2 errors");
	// The words of the settled one stand there for a moment longer.
	await slow(app);
	await app.open("Snow.ssl");
	const stale = await words("Accept both");
	expect(stale.length).toBe(2);
	await app.click(stale[0]!);
	expect(await text()).toBe(SNOW_SETTLED.trim());
	// Nor does the other button, over the one that is still in conflict.
	await app.click(stale[1]!, RIGHT);
	await app.keys("escape");
	expect(await text()).toBe(SNOW_SETTLED.trim());
	await app.click((await words("Accept incoming")).at(-1)!);
	const settled = SNOW_SETTLED.replace(/<<<<<<<[^]*/, "/* There;");
	await app.until("the last one is settled as it came in", async () => (await text()) === settled);
}));

/** The files that Source control lists, part after part, each with its folder and its letter. */
const files = async (app: RunningApp) => [...(await app.look("[data-panel=git]")).matchAll(/^\[\d+\] (?:button "(Staged Changes|Changes)"|option "([^"]*)")/gm)].map(([, part, row]) => (part ? `${part}:` : row)).join(" ");

test("new files are listed at their place by path, and a press on a row holds while git is looked at again", inApp({ files: { ...WELLS, "docs/a1.md": "# One\n" }, git: true, before: (folder, git) => {
	appendFileSync(join(folder, "schema/seed.sql"), "-- More\n");
	git("add", "-A");
	appendFileSync(join(folder, "docs/a1.md"), "More\n");
} }, async (app) => {
	await app.keys("mod+alt+g");
	await app.until("the two changes are listed", async () => (await files(app)) === "Staged Changes: seed.sql schema M Changes: a1.md docs M");
	/** Presses the button of a row, and lets go only when git was looked at again because of a new file. */
	const pressed = async (row: string, button: string, file: string, then: string) => {
		await app.hover(row);
		const at = await app.measure<{ x: number; y: number }>(`(() => { const box = document.querySelector("[aria-label='${button}']").getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
		const press = (type: "mousePressed" | "mouseReleased") => app["browser"].send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
		await press("mousePressed");
		writeFileSync(app.path(file), "# New\n");
		await app.until(`${file} is listed`, async () => (await files(app)) === then);
		await press("mouseReleased");
	};
	await pressed("a1.md docs M", "Stage a1.md", "docs/a2.md", "Staged Changes: seed.sql schema M Changes: a1.md docs M a2.md docs U");
	await app.until("it is staged", async () => (await files(app)) === "Staged Changes: a1.md docs M seed.sql schema M Changes: a2.md docs U");
	await pressed("seed.sql schema M", "Unstage seed.sql", "docs/a0.md", "Staged Changes: a1.md docs M seed.sql schema M Changes: a0.md docs U a2.md docs U");
	await app.until("it is not staged any more", async () => (await files(app)) === "Staged Changes: a1.md docs M Changes: a0.md docs U a2.md docs U seed.sql schema M");
	expect(app.git("status", "--porcelain")).toBe("M  docs/a1.md\n M schema/seed.sql\n?? docs/a0.md\n?? docs/a2.md");
}));

// As it comes from git on Windows, and with quotes that nobody needs.
const SKILL = '---\r\nname: gauge-notes\r\ndescription: "Notes of a gauge"\r\n---\r\n\r\nRead the level first.\r\n';
const SERVER = (command: string, station: string) => `${JSON.stringify({ mcpServers: { gauges: { transport: "stdio", command, args: ["a.js"], env: { STATION: station } } } }, null, 2)}\n`;
const [NOTES, SERVERS, EDIT, COMMAND] = [".opencode/skills/gauge-notes/SKILL.md", ".ssl-studio/mcp.json", ".cust-card-acts button:nth-child(2)", "[placeholder^='e.g. npx']"];
const [SKILLS_PAGE, SERVERS_PAGE] = [".cust-nav-item:nth-child(2)", ".cust-nav-item:nth-child(5)"];

test("text typed in Settings as JSON and in Customizations is there when one comes back, and after a restart, with the sign that it is not saved, and is not written over what the file has become", inApp({ files: { ...WELLS, [NOTES]: SKILL, [SERVERS]: SERVER("node", "W-01") }, settings: { minimap: false } }, async (app) => {
	const own = join(app.base, "home", ".config", "ssl-studio", "settings.json");
	// How much is not saved is told to the window, which waits with closing until that is kept.
	await app.measure(`(() => { const send = WebSocket.prototype.send; window.told = []; WebSocket.prototype.send = function (text) { const { method, args } = JSON.parse(text); if (method === "unsavedChanged") window.told.push(args[0]); return send.call(this, text); }; })()`);
	await app.keys("mod+,");
	await app.click("JSON");
	await app.click("User settings.json");
	await app.keys("mod+a");
	await app.type('{ "fontSize": 19 }');
	await app.sees('tab "Settings, unsaved changes"');
	await app.command("Configure Customizations");
	await app.sees("gauge-notes");
	await app.click(EDIT);
	await app.click("Description");
	await app.keys("end");
	await app.type(" and its float");
	await app.click(SERVERS_PAGE);
	await app.click(EDIT);
	await app.click(COMMAND);
	await app.keys("mod+a");
	await app.type("bun");
	await app.sees('tab "Agent Customizations, unsaved changes"');
	await app.until("the window is told of all three", async () => (await app.measure<number[]>("window.told")).at(-1) === 3);
	await app.click(SKILLS_PAGE);
	await app.click(SERVERS_PAGE);
	await app.sees('(= "bun"');
	await app.open("Depths.ssl");
	await app.keys("mod+,");
	await app.click("JSON");
	await app.sees('{ "fontSize": 19 }');
	await app.sees('tab "User 1 Unsaved"');

	writeFileSync(own, '{ "minimap": true }');
	await app.again();
	await app.command("Configure Customizations");
	await app.sees('(= "Notes of a gauge and its float")');
	await app.sees('tab "Agent Customizations, unsaved changes"');
	await app.click("Save");
	await app.saved(NOTES, SKILL.replace('"Notes of a gauge"', "Notes of a gauge and its float"));
	// What the form only passes on is in the file, as it is there now.
	await app.click(SERVERS_PAGE);
	await app.sees("Preserving 1 existing environment variable(s)");
	writeFileSync(app.path(SERVERS), SERVER("node", "W-02"));
	await app.click("Save Server");
	await app.saved(SERVERS, SERVER("bun", "W-02"));
	await app.sees('tab "Agent Customizations" ');
	await app.keys("mod+,");
	await app.sees('tab "User Unsaved"');
	await app.click("JSON");
	await app.sees('{ "fontSize": 19 }');
	await app.sees("This settings file changed outside the JSON editor.");
	await app.click("Save JSON");
	await app.sees("User settings.json changed on disk after you began to edit it. Saving would replace what is there.");
	expect(readFileSync(own, "utf8")).toBe('{ "minimap": true }');
	await app.click("Overwrite what is on disk");
	await app.until("it is saved", () => JSON.parse(readFileSync(own, "utf8")).fontSize === 19);
	await app.sees('tab "Settings" ');
}));

test("in Customizations, what is taken back or given up is no unsaved change, and what another program wrote meanwhile stays until one says otherwise", inApp({ files: { ...WELLS, [NOTES]: SKILL, [SERVERS]: SERVER("node", "W-01") } }, async (app) => {
	const [CLEAN, UNSAVED] = ['tab "Agent Customizations" ', 'tab "Agent Customizations, unsaved changes"'];
	await app.command("Configure Customizations");
	await app.sees("gauge-notes");
	await app.click(EDIT);
	await app.click("Description");
	await app.keys("end");
	await app.type("s");
	await app.sees(UNSAVED);
	await app.keys("backspace");
	await app.sees(CLEAN);
	await app.type(" II");
	const THEIRS = SKILL.replace("Read", "Write down");
	writeFileSync(app.path(NOTES), THEIRS);
	// Closed, with "Save", and then not saved after all: it stays open.
	await app.click("Close editor");
	await app.click("Save");
	await app.sees("“gauge-notes” changed on disk after you began to edit it.");
	await app.keys("escape");
	await app.sees('(= "Notes of a gauge II"');
	await app.sees(UNSAVED);
	expect(app.disk(NOTES)).toBe(THEIRS);
	rmSync(app.path(NOTES));
	await app.open("Depths.ssl");
	await app.command("Configure Customizations");
	await app.sees("This file is no longer on disk. Save to put it back.");
	await app.click("Revert");
	await app.sees('(= "Notes of a gauge"');
	await app.click("Save");
	await app.saved(NOTES, SKILL.replaceAll("\r\n", "\n"));
	await app.click("Description");
	await app.type("My ");
	await app.sees(UNSAVED);
	await app.click("Delete skill gauge-notes");
	await app.click("Delete");
	await app.sees(CLEAN);

	await app.click(SERVERS_PAGE);
	const types = async (command: string) => {
		await app.click(EDIT);
		await app.click(COMMAND);
		await app.keys("mod+a");
		await app.type(command);
		await app.sees(UNSAVED);
	};
	await types("bun");
	writeFileSync(app.path(SERVERS), SERVER("deno", "W-01"));
	await app.click("Save Server");
	await app.sees("“gauges” changed on disk after you began to edit it.");
	await app.keys("escape");
	expect(app.disk(SERVERS)).toBe(SERVER("deno", "W-01"));
	await app.click("Cancel");
	await app.sees(CLEAN);
	await types("bun run");
	await app.click("Remove gauges");
	await app.click("Remove server");
	await app.sees(CLEAN);
	await app.seesNo("Save Server");
}));

/** A stand-in for opencode, which answers every question with the same words. No model is asked. */
const FAKE = { SSL_STUDIO_OPENCODE: JSON.stringify([process.execPath, join(import.meta.dir, "fake-opencode.ts")]) };

test("a ticket that a conversation is about is under the question for as long as that conversation goes on: not in one that is opened, begun, or left by a deletion", inApp({ files: { ...WELLS, "docs/tickets/WL-9.md": WELLS["docs/tickets/WL-7.md"]!.replaceAll("WL-7", "WL-9") }, settings: { agentModel: "ollama/qwen3:14b" }, env: FAKE }, async (app) => {
	const panel = "[data-panel=agent]";
	const asks = async (question: string) => {
		await app.click("Question for the agent");
		await app.type(question);
		await app.keys("enter");
		await app.sees(new RegExp(`${question.replace("?", "\\?")}\\n[^]*Fake reply\\.\\n[^]*button "Send"`), panel);
	};
	const fromHistory = async (words: string) => {
		await app.click("Conversation history");
		await app.click(new RegExp(`\\[(\\d+)\\] option "${words}`).exec(await app.look("[role=dialog]"))![1]!);
	};
	await app.click("Agent");
	await asks("How deep is it?");
	await app.seesNo("Leave out WL-", panel);
	await app.click("New conversation");
	for (const leave of [() => fromHistory("How deep is it"), () => app.click("New conversation"), async () => (await fromHistory("Delete current conversation"), await app.click("Delete conversation"))]) {
		await asks("Is WL-9 done?");
		await app.sees('button "Leave out WL-9"', panel);
		await leave();
		await app.seesNo("Leave out WL-9", panel);
		await app.seesNo("Is WL-9 done?", panel);
	}
}));

const LEVELS = [":PROCEDURE LevelsOf;", ":PARAMETERS sGauge;", ":DECLARE nLevel, unclosed_delimiter;", "\tnLevel := Today(;", "\t:RETURN nLevel;", ":ENDPROC;", ""].join("\n");
const FLOWS = [":PROCEDURE FlowsOf;", ":PARAMETERS sGauge;", ":DECLARE flow;", "\tflow := 1;", "\t:RETURN flow;", ":ENDPROC;", ""].join("\n");

test("a rule under Findings shows its findings in Problems and no other, whatever Problems was narrowed to before, until its cross is pressed", inApp({ files: { ...WELLS, "src/Rivers/Levels.ssl": LEVELS, "src/Rivers/Flows.ssl": FLOWS } }, async (app) => {
	const bottom = "section[aria-label='Bottom panel']";
	const [LEVEL, FLOW, OPEN] = ["Variable 'unclosed_delimiter' should", "Variable 'flow' should", "Unclosed '('"];
	const shown = async () => {
		const now = await app.look(bottom);
		return [LEVEL, FLOW, OPEN].filter((each) => now.includes(each));
	};
	const shows = (wanted: string[]) => app.until(() => `Problems shows ${wanted.join(", ")}`, async () => Bun.deepEquals(await shown(), wanted));
	await app.open("Flows.ssl");
	await app.open("Levels.ssl");
	await app.click("Health");
	await shows([LEVEL, FLOW, OPEN]);
	await app.click(FLOW);
	await app.click("Levels.ssl");
	await app.click("Filter Problems");
	await app.click("Filter by Text…");
	await app.type("flows");
	await shows([FLOW]);
	await app.click("unclosed_delimiter 1");
	await shows([OPEN]);
	await app.click("Close the bottom panel");
	await app.click("hungarian_notation 1");
	await shows([LEVEL, FLOW]);
	await app.sees('button "Filter Problems: a filter is on"', bottom);
	await app.click("hungarian_notation only");
	await shows([LEVEL, FLOW, OPEN]);
	await app.seesNo("a filter is on", bottom);
	// Cleared with the other filters, it is off as well.
	await app.click("hungarian_notation 1");
	await shows([LEVEL, FLOW]);
	await app.click("Filter Problems");
	await app.click("Clear Filters");
	await shows([LEVEL, FLOW, OPEN]);
}));

test("the name of a tab says that its text is not saved for as long as its dot is there, also with Settings or a comparison in front", inApp({ files: WELLS, beside: { stations: { "Snow.ssl": "/* Snow;\n" } }, git: true, before: (folder) => writeFileSync(join(folder, "schema/seed.sql"), "-- None yet.\n") }, async (app) => {
	/** The tabs of the editor as they are read out, and those of them that have a dot. */
	const tabs = () => app.measure<[string[], string[]]>(`(() => {
		const all = [...document.querySelectorAll("[role=tablist][aria-label='Open files'] [role=tab]")];
		const dot = (tab) => [...tab.querySelectorAll(".dot")].some((each) => each.getBoundingClientRect().width > 0 && getComputedStyle(each).visibility !== "hidden");
		return [all, all.filter(dot)].map((some) => some.map((tab) => tab.getAttribute("aria-label")));
	})()`);
	const says = (...all: string[]) => app.until(() => `the tabs are ${all.join(" | ")}`, async () => Bun.deepEquals(await tabs(), [all, all.filter((each) => each.endsWith("unsaved changes"))]));
	await app.open("Snow.ssl");
	await app.click("stations", RIGHT);
	await app.click("Mark as Read-Only");
	await app.open("Depths.ssl");
	await app.command("Pin or unpin tab");
	await app.open("Weekly.ssl");
	await app.toEnd();
	await app.type("/* Of last week;");
	await says("Depths.ssl, pinned", "Snow.ssl, read-only", "Weekly.ssl, unsaved changes");
	await app.keys("mod+,");
	await says("Depths.ssl, pinned", "Snow.ssl, read-only", "Weekly.ssl, unsaved changes", "Settings");
	await app.keys("mod+alt+g");
	await app.click("seed.sql schema M");
	await says("Depths.ssl, pinned", "Snow.ssl, read-only", "Weekly.ssl, unsaved changes", "seed.sql (diff)");
	await app.open("Weekly.ssl");
	await app.keys("mod+s");
	await says("Depths.ssl, pinned", "Snow.ssl, read-only", "Weekly.ssl");
	// What another program made of the file is said beside it, and does not take its place.
	await app.type("/* Again;");
	await app.keys("mod+,");
	writeFileSync(app.path("src/Reports/Weekly.ssl"), ":RETURN 2;\n");
	await says("Depths.ssl, pinned", "Snow.ssl, read-only", "Weekly.ssl, changed on disk, unsaved changes", "Settings");
}));

test("a commit that asks something is made nowhere when another window takes its repository out of the project meanwhile, and that is said", inApp({ files: WELLS, git: true, beside: { stations: { "Rain.ssl": ":RETURN 1;\n" } }, before: (folder, git) => {
	git("-C", join(folder, "../stations"), "init");
	git("-C", join(folder, "../stations"), "add", "Rain.ssl");
	appendFileSync(join(folder, "AGENTS.md"), "More.\n");
} }, async (app) => {
	const stations = join(app.folder, "../stations");
	await app.keys("mod+alt+g");
	await app.sees("AGENTS.md");
	await app.click("Commit message for wells");
	await app.type("The wells of the year");
	await app.keys("mod+enter");
	await app.sees("Nothing is staged. Commit AGENTS.md?", "[role=dialog]");
	await app.measure(`new Promise((done) => {
		const other = new WebSocket("ws://" + location.host + "/backend?token=" + document.querySelector("meta[name=ssl-studio-token]").content);
		other.onopen = () => other.send(JSON.stringify({ id: 1, method: "removeWorkspaceFolder", args: [${JSON.stringify(app.folder)}] }));
		other.onmessage = (said) => JSON.parse(said.data).id === 1 && (other.close(), done(said.data));
	})`);
	await app.seesNo("wells", "[data-panel=git]");
	await app.keys("enter");
	await app.sees("Not committed: “wells” is not in this project any more.");
	expect(app.git("log", "--format=%s").trim().split("\n").length).toBe(1);
	expect([app.git("status", "--porcelain").trim(), app.git("-C", stations, "status", "--porcelain").trim()]).toEqual(["M AGENTS.md", "A  Rain.ssl"]);
}));
