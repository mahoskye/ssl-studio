// The parts of the app that `pressEverything` walks through, each with a project that has something in it and the way there.
// What stands here is how a part is opened. What is pressed in it is found in the page.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "bun:test";
import { inApp, type SetUp } from "./runningApp";
import { pressEverything, type Hand, type Left, type Part } from "./runningKeyboard";
import { DEPTHS, REPORT, WELLS } from "./runningProject";

const panel = (id: string) => `[data-panel=${id}]`;
/** The keyboard in the editor, where a person comes from. */
const inEditor = (hand: Hand) => hand.keys("mod+1");
type Way = (hand: Hand) => Promise<void>;
const files = (...names: string[]): Way => async (hand) => {
	for (const name of names) await hand.file(name);
};
/** The same at the start of the file. */
const atTheTop = async (hand: Hand) => (await hand.keys("mod+1"), await hand.app.toStart(), await hand.still());
/** Replace in the code editor, which has VS Code's key for it on each system. */
const replaces = (hand: Hand) => hand.keys(hand.app["mac"] ? "meta+alt+f" : "ctrl+h");
/** One after the other, and in the end the keyboard in the editor. */
const and = (...ways: Way[]): Way => async (hand) => {
	for (const way of ways) await way(hand);
	await inEditor(hand);
};
/** A panel at the side of the window. */
const beside = (id: string, button: string): Way => (hand) => hand.panel(id, button);
/** A tab of the panel below. */
const below = (tab: string): Way => async (hand) => {
	if (!(await hand.sees("section.bottom"))) await hand.click(".layout-controls [aria-label='Bottom panel']");
	await hand.click(`.bottom-tabs [role=tab]:nth-child(${["Problems", "Output", "Terminal", "Debug"].indexOf(tab) + 1})`);
};
const unfolded = (what: string): Way => async (hand) => void ((await hand.sees(`${what}[aria-expanded=true]`)) || (await hand.click(what)));
const press = (what: string): Way => (hand) => hand.click(what);
/** Words in a box, instead of what is there. */
const fill = (box: string, words: string): Way => async (hand) => (await hand.click(box), await hand.keys("mod+a"), await hand.type(words));
const keys = (...combos: string[]): Way => (hand) => hand.keys(...combos);
const command = (words: string): Way => (hand) => hand.command(words);
const until = (what: string): Way => (hand) => hand.there(what);
const put = (folder: string, files: Record<string, string>) => {
	for (const [path, text] of Object.entries(files)) mkdirSync(dirname(join(folder, path)), { recursive: true }), writeFileSync(join(folder, path), text);
};

const FLOWS = ":PROCEDURE FlowsOf;\n:PARAMETERS sGauge;\n:DECLARE flow, sUnused;\n\tflow := 1;\n\t:RETURN flow;\n:ENDPROC;\n";

/** A stand-in for opencode, which answers every question with the same words. No model is asked. */
const AGENT = { SSL_STUDIO_OPENCODE: JSON.stringify([process.execPath, join(import.meta.dir, "fake-opencode.ts")]) };

/** Stands in for the bridge to STARLIMS (docs/STARLIMS-DEBUG-BRIDGE.md): a script it is asked to run goes through three steps. */
let bridgeAt = "";
const bridge = () => {
	if (bridgeAt) return bridgeAt;
	const step = (at: number, line: number, locals: object) => ({ step: at, script: "Wells.Depths", path: "src/Wells/Depths.ssl", procedure: "DepthOf", line, locals, me: {}, publics: {}, session: {} });
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: (req) => Response.json(new URL(req.url).pathname === "/health"
			? { ok: true, bridgeVersion: "1.0", environment: "DEV", production: false, capabilities: { runScript: true, runDataSource: true, traceReplay: true, rollback: true } }
			: { ok: true, elapsedMs: 12, returnValue: 12.5, output: [{ category: "stdout", text: "Well W-01 looked at", line: 9 }], traceFrames: [step(1, 9, { sWell: "W-01" }), step(2, 10, { sWell: "W-01", aSeen: ["W-02", "W-03"] }), step(3, 11, { sWell: "W-01", nDepth: 12.5 })] }),
	});
	server.unref();
	return (bridgeAt = `http://127.0.0.1:${server.port}`);
};

/** One file's share. `begin` is done once, before the first part: what is there from then on is the beginning. */
export type Group = { setUp: SetUp; begin?: (hand: Hand) => Promise<void>; parts: Part[] };

const SKILL = '---\nname: gauge-notes\ndescription: "Notes of a gauge"\n---\n\nRead the level first.\n';
const SERVERS = `${JSON.stringify({ mcpServers: { gauges: { transport: "stdio", command: "node", args: ["a.js"] } } }, null, 2)}\n`;
const PLAN = "design/Levels.plan.json";
const LEVELS = `${JSON.stringify({
	version: 1,
	title: "Check the levels",
	groups: [],
	nodes: [
		{ id: "n1", kind: "start", text: "Start" },
		{ id: "n2", kind: "step", text: "Read the gauge" },
		{ id: "n3", kind: "decision", text: "Is it dry?" },
		{ id: "n4", kind: "step", text: "Mark it", notes: "In red." },
		{ id: "n5", kind: "end", text: "End" },
	],
	edges: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }, { from: "n3", to: "n4", label: "yes" }, { from: "n3", to: "n5", label: "no" }, { from: "n4", to: "n5" }],
	tests: [{ id: "t1", title: "The dry gauge", node: "n4", journey: 1, given: "It reads 0", expect: "It is marked" }, { id: "t2", title: "Water stands in it", node: "n3", journey: 2, given: "A week of rain", expect: "End" }],
}, null, 2)}\n`;

/** Weekly.ssl in a second commit, and changed since. */
const twoCommits = (folder: string, git: (...args: string[]) => string) => {
	put(folder, { "src/Reports/Weekly.ssl": REPORT.replace("aLines := {};", "aLines := {}; /* None yet;") });
	git("commit", "-q", "-am", "Second");
	put(folder, { "src/Reports/Weekly.ssl": REPORT });
};
const savedTwice = and(files("Weekly.ssl"), inEditor, (hand) => hand.type("/* a;"), keys("mod+s"), (hand) => hand.type("/* b;"), keys("mod+s"));

const CUSTOM = { ...WELLS, ".opencode/skills/gauge-notes/SKILL.md": SKILL, ".ssl-studio/mcp.json": SERVERS };
const PAGES = ["Instructions", "Skills", "Agents", "Prompts", "Servers"];
const customizations = (page: string, least: number, within = ".cust-content"): Part => ({ name: `Customizations: ${page}`, least, within, open: async (hand) => (await hand.command("Configure Customizations"), await hand.click(`.cust-nav-item:nth-child(${PAGES.indexOf(page) + 1})`)) });

/** What is not pressed: nothing today. All of it would stand here, each with its reason, and the test fails when one of them is no longer there. */
export const LEFT_OUT: Left[] = [];

export const GROUPS: Record<string, Group> = {
	files: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("wells.csv", "Depths.ssl", "Weekly.ssl"),
		parts: [
			{ name: "Explorer", least: 13, within: panel("explorer"), open: and(beside("explorer", "Explorer")) },
		],
	},
	tabs: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("wells.csv", "Depths.ssl", "Weekly.ssl"),
		parts: [
			{ name: "Tabs", least: 3, within: ".tabs", open: and() },
			{ name: "Status bar", least: 6, within: ".statusbar", open: and() },
		],
	},
	search: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("Depths.ssl"),
		parts: [
			{ name: "Search", least: 14, within: panel("search"), open: and(beside("search", "Search"), fill(`${panel("search")} [data-autofocus]`, "Mill"), until(`${panel("search")} [role=treeitem]`)) },
		],
	},
	finding: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("Depths.ssl"),
		parts: [
			{ name: "Find bar", least: 9, within: ".find-widget", open: and(inEditor, replaces, keys("mod+a"), (hand) => hand.type("sWell"), until(".find-widget")) },
			{ name: "Reference", least: 6, within: panel("reference"), open: and(beside("reference", "Reference"), fill(`${panel("reference")} [data-autofocus]`, "limsst")) },
		],
	},
	outline: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("Depths.ssl"),
		parts: [
			{ name: "Outline", least: 4, within: panel("objects"), open: and(beside("objects", "Document outline")) },
		],
	},
	git: {
		setUp: {
			files: { ...WELLS, "docs/notes.md": "# Notes\n" },
			git: true,
			env: AGENT,
			before: (folder, git) => {
				appendFileSync(join(folder, "docs/notes.md"), "One.\n");
				git("stash", "push", "-q", "-m", "Before the pumps");
				put(folder, { "src/Reports/Weekly.ssl": REPORT.replace("aLines := {};", "aLines := {}; /* None yet;"), "schema/seed.sql": "-- None yet.\n" });
				git("commit", "-q", "-am", "Second");
				put(folder, { "src/Reports/Weekly.ssl": REPORT, "src/Wells/Depths.ssl": `${DEPTHS}/* More;\n`, "docs/new.md": "# New\n" });
				git("add", "src/Wells/Depths.ssl");
			},
		},
		begin: files("Weekly.ssl"),
		parts: [
			{ name: "Source control", least: 19, within: panel("git"), open: and(beside("git", "Source control"), unfolded(".git-stashes"), until(".git-stash")) },
		],
	},
	history: {
		setUp: { files: WELLS, git: true, env: AGENT, before: twoCommits },
		begin: savedTwice,
		parts: [
			{ name: "History", least: 15, within: panel("history"), open: and(beside("history", "History")) },
		],
	},
	conflict: {
		setUp: {
			files: WELLS,
			git: true,
			env: AGENT,
			before: (folder, git) => {
				git("switch", "-q", "-c", "snow");
				put(folder, { "src/Reports/Weekly.ssl": REPORT.replace("aLines := {};", "aLines := {1};"), "AGENTS.md": "# Snow\n" });
				git("commit", "-q", "-am", "Snow");
				git("switch", "-q", "main");
				put(folder, { "src/Reports/Weekly.ssl": REPORT.replace("aLines := {};", "aLines := {2};"), "AGENTS.md": "# Rain\n" });
				git("commit", "-q", "-am", "Rain");
				try {
					git("merge", "-q", "snow");
				} catch {
					// It ends in a conflict, as it is to.
				}
			},
		},
		begin: files("Weekly.ssl"),
		parts: [{ name: "Source control in a conflict", least: 14, within: panel("git"), open: and(beside("git", "Source control")) }],
	},
	docs: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("weekly-list.md"),
		parts: [
			{ name: "Docs", least: 7, within: panel("docs"), open: and(beside("docs", "Docs")) },
		],
	},
	document: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("weekly-list.md"),
		parts: [
			{ name: "Info of a document", least: 11, within: panel("objects"), open: and(beside("objects", "Document outline"), press(`${panel("objects")} [role=tab]`)) },
			{ name: "Outline of a document", least: 3, within: panel("objects"), open: and(beside("objects", "Document outline"), press(`${panel("objects")} [role=tab]:nth-child(2)`)) },
		],
	},
	below: {
		setUp: { files: { ...WELLS, "src/Rivers/Flows.ssl": FLOWS }, env: AGENT },
		begin: files("Flows.ssl"),
		parts: [
			{ name: "Problems", least: 8, within: "section.bottom", open: and(below("Problems"), until("[aria-label='Problems in workspace'] [role=option]")) },
			{ name: "Output", least: 4, within: ".bottom-tab-acts, .output", open: and(below("Output")) },
		],
	},
	terminal: {
		setUp: { files: { ...WELLS, "src/Rivers/Flows.ssl": FLOWS }, env: AGENT },
		begin: files("Flows.ssl"),
		parts: [
			{ name: "Terminal", least: 5, within: ".bottom-tab-acts, [data-panel=terminal]", open: and(below("Terminal"), until(".xterm")) },
			{ name: "Health", least: 6, within: panel("health"), open: and(beside("health", "Health")) },
		],
	},
	debug: {
		setUp: { files: WELLS, env: AGENT },
		begin: and(files("Depths.ssl"), inEditor, keys("mod+f9", "pagedown", "mod+f9")),
		parts: [
			{ name: "Run and Debug", least: 17, within: panel("debug"), open: and(beside("debug", "Run and Debug")) },
		],
	},
	console: {
		setUp: { files: WELLS, env: AGENT },
		begin: files("DeepWells.sql"),
		parts: [
			{ name: "Debug Console", least: 6, within: ".bottom-tab-acts, .debug-console-root", open: and(beside("debug", "Run and Debug"), fill("[aria-label='Value for nLeast']", "9"), keys("mod+shift+f5"), until(".debug-grid-wrap")) },
		],
	},
	paused: {
		setUp: { files: WELLS, env: AGENT, get settings() { return { debugServerUrl: bridge() }; } },
		begin: files("Depths.ssl"),
		parts: [{ name: "Run and Debug, stopped at a step", least: 18, within: panel("debug"), open: async (hand) => (await hand.panel("debug", "Run and Debug"), await hand.click(".debug-run-btn"), await hand.there(".debug-toolbar"), await inEditor(hand)) }],
	},
	settings: {
		setUp: { files: WELLS, settings: { minimap: false }, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: [{ name: "Settings", least: 9, within: ".tabs, .settings-topbar, .settings-scope-tabs, .settings-toc", open: keys("mod+,") }],
	},
	options: {
		setUp: { files: WELLS, settings: { minimap: false }, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: [{ name: "Options in Settings", least: 14, within: ".settings-content", open: keys("mod+,") }],
	},
	shortcuts: {
		setUp: { files: WELLS, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: [{ name: "Keyboard Shortcuts", least: 10, within: ".settings-content", open: async (hand) => (await hand.keys("mod+,"), await hand.click(".settings-toc-item:last-child")) }],
	},
	customizations: {
		setUp: { files: CUSTOM, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: [customizations("Instructions", 11, ".center"), customizations("Skills", 4)],
	},
	servers: {
		setUp: { files: CUSTOM, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: [customizations("Agents", 1), customizations("Prompts", 1), customizations("Servers", 4)],
	},
	drawers: {
		setUp: { files: CUSTOM, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: ([["Skills", 4], ["Servers", 3]] as const).map(([page, least]) => ({ name: `Customizations: ${page}, one that is edited`, least, within: ".cust-drawer, .cust-mcp-form", open: async (hand) => (await customizations(page, least).open(hand), await hand.press(".cust-content", 'button "Edit"'), await hand.there(".cust-drawer, .cust-mcp-form")) })),
	},
	ticket: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("WL-7.md"),
		parts: [{ name: "Info of a ticket", least: 14, within: panel("objects"), open: and(beside("objects", "Document outline"), press(`${panel("objects")} [role=tab]`)) }],
	},
	questions: {
		setUp: { files: WELLS, git: true, env: AGENT, before: twoCommits },
		begin: savedTwice,
		parts: [
			{ name: "Whether to discard", least: 1, holds: true, within: "[role=dialog], [role=alertdialog]", open: async (hand) => (await atTheTop(hand), await hand.panel("git", "Source control"), await hand.app.hover(`${panel("git")} [role=option]`), await hand.click(`${panel("git")} [aria-label^='Discard the changes to']`)) },
		],
	},
	notices: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: [
			{ name: "A notice", least: 2, within: ".toasts", open: and(inEditor, keys("f4"), command("About SSL Studio")) },
			{ name: "The list of notices", least: 3, within: ".notice-list", open: async (hand) => (await and(keys("f4"), command("About SSL Studio"))(hand), await hand.click(".status-bell")) },
		],
	},
	lists: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: [
			{ name: "Go to file", least: 2, holds: true, within: "[role=dialog]", open: async (hand) => (await atTheTop(hand), await hand.keys("mod+p"), await hand.type("e")) },
			{ name: "All commands", least: 3, holds: true, within: "[role=dialog]", open: async (hand) => (await atTheTop(hand), await hand.keys("mod+shift+p"), await hand.type("about")) },
		],
	},
	dialogs: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: [
			{ name: "Folder browser", least: 8, holds: true, within: "[role=dialog]", open: async (hand) => (await atTheTop(hand), await hand.command("Add folder to workspace")) },
		],
	},
	forms: {
		setUp: { files: WELLS, git: true, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: [
			{ name: "New ticket", least: 2, holds: true, within: "[role=dialog]", open: async (hand) => (await atTheTop(hand), await hand.command("New ticket")) },
			{ name: "Style profile", least: 19, holds: true, within: "[role=dialog]", open: async (hand) => (await atTheTop(hand), await hand.command("Style profile")) },
		],
	},
	changes: {
		setUp: { files: WELLS, git: true, settings: { agentModel: "ollama/qwen3:14b" }, env: { ...AGENT, FAKE_EDITS: JSON.stringify([{ path: "src/Wells/Depths.ssl", old_text: "nDepth;", new_text: "nDepth, nOld;" }, { path: "src/Reports/Weekly.ssl", old_text: "\taLines := {};", new_text: "\taLines := {};\n\t/* One line for each well;" }]) } },
		begin: files("Weekly.ssl"),
		parts: [{ name: "What the agent changed", least: 6, within: ".agent-changes", open: async (hand) => {
			await hand.panel("agent", "Agent");
			if (!(await hand.sees("[aria-label^='Undo the change']"))) await fill("[aria-label='Question for the agent']", "Read the depths once")(hand), await hand.keys("enter");
			await hand.there("[aria-label^='Undo the change']");
			await hand.there(".agent-reply-actions");
			await inEditor(hand);
		} }],
	},
	table: {
		setUp: { files: WELLS, env: AGENT },
		begin: files("wells.csv"),
		parts: [
			{ name: "Table", least: 15, within: ".group", open: inEditor },
			{ name: "Find bar of a table", least: 9, within: ".table-find-bar", open: async (hand) => (await inEditor(hand), await hand.keys("mod+h"), await hand.type("W-0")) },
		],
	},
	blocks: {
		setUp: { files: WELLS, env: AGENT },
		begin: files("Depths.ssl"),
		parts: [{ name: "Blocks", least: 23, within: ".group", open: async (hand) => (await hand.click("[aria-label='View of this script'] button:nth-child(2)"), await hand.there(".wb-card")) }, { name: "Add to script, in Blocks", least: 1, holds: true, within: "[role=menu]", open: async (hand) => ((await hand.sees(".wb-card")) || (await hand.click("[aria-label='View of this script'] button:nth-child(2)")), await hand.click("[aria-label='Add to script']")) }],
	},
	chart: {
		setUp: { files: { ...WELLS, [PLAN]: LEVELS }, env: AGENT, size: { width: 1440, height: 1100 } },
		begin: files("Levels.plan.json"),
		parts: [
			{ name: "Chart", least: 12, within: ".group", open: async () => {} },
		],
	},
	palette: {
		setUp: { files: { ...WELLS, [PLAN]: LEVELS }, env: AGENT, size: { width: 1440, height: 1100 } },
		begin: files("Levels.plan.json"),
		parts: [
			{ name: "Palette of a chart", least: 12, within: panel("palette"), open: beside("palette", "Palette") },
		],
	},
	tests: {
		setUp: { files: { ...WELLS, [PLAN]: LEVELS }, env: AGENT, size: { width: 1440, height: 1100 } },
		begin: files("Levels.plan.json"),
		parts: [
			{ name: "Tests of a chart", least: 11, within: "[aria-label='Plan tests']", open: async (hand) => (await hand.panel("palette", "Palette"), await unfolded("[aria-label='Plan tests'] [aria-expanded]")(hand), await inEditor(hand)) },
		],
	},
	graph: {
		setUp: { files: WELLS, env: AGENT },
		begin: files("Weekly.ssl"),
		parts: [{ name: "Call graph", least: 12, within: ".center", open: async (hand) => ((await hand.sees(".graph")) || (await hand.keys("ctrl+shift+g")), await hand.there(".graph [role=button]")) }],
	},
	agent: {
		setUp: { files: WELLS, git: true, env: AGENT, settings: { agentModel: "ollama/qwen3:14b" } },
		begin: and(files("Weekly.ssl"), beside("agent", "Agent"), fill("[aria-label='Question for the agent']", "How deep is WL-7?"), keys("enter"), until(".agent-reply-actions")),
		parts: [{ name: "Agent", least: 9, within: panel("agent"), open: and(beside("agent", "Agent"), until(".agent-reply-actions")) }],
	},
};

/** The file that walks through a group: each has its own, so that they run side by side. */
export const walkedIn = (group: string) => `running.keyboard-${group}.test.ts`;

/** The test of a file: every press in the parts of its group leaves the keyboard where a person would look for it. */
export function walkThrough(file: string) {
	const [, group] = Object.entries(GROUPS).find(([name]) => walkedIn(name) === file)!;
	test(`after everything that can be pressed the keyboard is where one was or where one goes: ${group.parts.map((part) => part.name).join(", ")}`, inApp({ ...group.setUp, lastWord: 880_000 }, async (app) => {
		const { outcomes, unfit } = await pressEverything(app, group.parts, LEFT_OUT, group.begin);
		expect(outcomes.filter((each) => each.wrong).map((each) => `${each.part}: ${each.says} by ${each.by}: ${each.wrong}`)).toEqual([]);
		// The beginning came again after each press: otherwise the next one was asked of something else.
		expect(outcomes.filter((each) => each.back.startsWith("NOT THE SAME")).map((each) => `${each.part}: ${each.says} by ${each.by}: ${each.back}`)).toEqual([]);
		expect(unfit).toEqual([]);
		// About a minute here, and several on a slow machine beside others.
	}), 900_000);
}
