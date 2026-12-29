// The everyday task `commit` (docs/qa/README.md), in the running app: a long list of changes, the ticket that is named in
// three places, and a commit that is found by its number.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CTRL, inApp, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

const GAUGES = Object.fromEntries(Array.from({ length: 24 }, (_, at) => [`src/Gauge${at + 10}.ssl`, ":RETURN 1;\n"]));
const TIDES = Object.fromEntries(Array.from({ length: 24 }, (_, at) => [`src/Tide${at + 10}.ssl`, ":RETURN 1;\n"]));
/** What stands at the top of the list of changes, as it is seen: the heads there, from the top down. */
const heads = (app: RunningApp) =>
	app.measure(`(() => {
		const { top, left } = document.querySelector(".git-changes-body").getBoundingClientRect();
		const seen = Array.from({ length: 60 }, (_, at) => document.elementFromPoint(left + 60, top + 2 + at * 2)?.closest(".git-repo-section-head, .git-sec-head, [data-row]"));
		const until = seen.findIndex((one) => one?.matches("[data-row]"));
		return [...new Set(seen.slice(0, until))].filter(Boolean).map((one) => one.querySelector(".git-repo-section-title, .git-sec-title, .git-repo-name")?.textContent ?? one.textContent);
	})()`);
/** Which of the heads the rows are seen through, the mouse where it is. A theme that is brought along may have a colour for that which is partly see-through. */
const seeThrough = (app: RunningApp) =>
	app.measure(`(() => {
		document.documentElement.style.setProperty("--hover", "#6e76811a");
		const ink = new OffscreenCanvas(1, 1).getContext("2d");
		return [...document.querySelectorAll(".git-repo-section-head, .git-sec-head")].filter((head) => {
			ink.clearRect(0, 0, 1, 1);
			ink.fillStyle = getComputedStyle(head).backgroundColor;
			ink.fillRect(0, 0, 1, 1);
			return ink.getImageData(0, 0, 1, 1).data[3] < 255;
		}).map((head) => head.textContent);
	})()`);
/** Whether all of what has the keyboard is in sight, its first line and its last. */
const inSight = (app: RunningApp) =>
	app.measure(`(() => {
		const { top, bottom, left, width } = document.activeElement.getBoundingClientRect();
		return [top + 2, bottom - 2].every((y) => document.activeElement.contains(document.elementFromPoint(left + width / 2, y)));
	})()`);

test("the head of a group of changes stays over its rows with its button, below that of its repository, and no row that has the keyboard is under them", inApp({ files: { ...WELLS, ...GAUGES }, git: true, beside: { tides: TIDES }, settings: { uiScale: 1.6 }, size: { width: 720, height: 800 }, before: (folder, git) => {
	const tides = join(folder, "..", "tides");
	for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "First"]]) git("-C", tides, ...args);
	for (const path of Object.keys(TIDES)) writeFileSync(join(tides, path), ":RETURN 2;\n");
	for (const path of Object.keys(GAUGES)) writeFileSync(join(folder, path), ":RETURN 2;\n");
} }, async (app) => {
	/** Down with the wheel, then to the last row, and back up with the arrow keys. */
	const downAndUp = async (...over: string[]) => {
		await app.sees("Gauge10.ssl");
		// At its beginning: in a narrow panel its buttons are over the middle of it.
		await app.click(await app.measure(`(({ left, top }) => ({ x: left + 12, y: top + 8 }))(document.querySelector(".git-changes-tree [data-row]").getBoundingClientRect())`), CTRL);
		await app.wheel(400, ".git-changes-body");
		expect(await heads(app)).toEqual(over);
		await app.keys("end");
		expect(await app.keyboard()).toContain("Gauge33.ssl");
		const covered: string[] = [];
		for (let at = 0; at < 8; at++) {
			await app.keys("up");
			if (!(await inSight(app))) covered.push(await app.keyboard());
		}
		expect([covered, await app.keyboard(), await heads(app)]).toEqual([[], 'option "Gauge25.ssl src M"', over]);
		for (const head of [".git-repo-section-head", ".git-sec-head"].slice(-over.length)) {
			await app.hover(head);
			expect([head, await heads(app), await seeThrough(app)]).toEqual([head, over, []]);
		}
		// Where the list has room for hardly a row, the heads go with the others.
		const room = (flex: string) => app.measure(`void (document.querySelector(".git-changes-body").style.flex = "${flex}")`);
		await room("0 0 6em");
		await app.wheel(120, ".git-changes-body");
		expect(await heads(app)).toEqual([]);
		await room("");
	};
	await app.keys("mod+alt+g");
	await app.sees(/button "\+ WL-7:"/, "[aria-label='wells repository']");
	await downAndUp("wells", "Changes");
	// What is above the rows does not come to lie under the head of the repository either.
	await app.keys("end");
	const above: string[] = [];
	for (let at = 0; at < 7; at++) {
		await app.keys("shift+tab");
		if (!(await inSight(app))) above.push(await app.keyboard());
	}
	expect([above, await app.keyboard()]).toEqual([[], 'button "+ WL-7:"']);
	await app.hover(await app.in("[aria-label='wells repository']", "Changes"));
	await app.click("Stage All Changes");
	await app.until("all of it is staged", () => app.git("diff", "--name-only") === "");
	await app.command("Workspaces: Remove Folder from Workspace…");
	await app.type("tides");
	await app.keys("enter");
	await app.seesNo("Source Control Repositories");
	await downAndUp("Staged Changes");
	await app.hover("Staged Changes");
	await app.click("Unstage all");
	await app.until("none of it is staged", () => app.git("diff", "--cached", "--name-only") === "");
}));

/** A stand-in for opencode, which answers every question with the same words. No model is asked. */
const FAKE = { SSL_STUDIO_OPENCODE: JSON.stringify([process.execPath, join(import.meta.dir, "fake-opencode.ts")]) };
const DRY = WELLS["docs/tickets/WL-7.md"]!.replaceAll("WL-7", "WL-8").replaceAll("The weekly list names every well", "A dry well is marked");

test("the commit box, Ticket commits and the agent name the same ticket: the one the changed files are for, beside the active one, and not one that is closed", inApp({ files: { ...WELLS, "docs/tickets/WL-8.md": DRY.replace("in progress", "to do"), "CHANGES.md": "# Changes\n\n- WL-5: The first list\n" }, git: true, settings: { agentModel: "ollama/qwen3:14b" }, env: FAKE, before: (folder) => {
	writeFileSync(join(folder, "CHANGES.md"), "# Changes\n\n- WL-8: A dry well is marked\n- WL-5: The first list\n");
	writeFileSync(join(folder, "src/Reports/Weekly.ssl"), ":RETURN 3;\n");
} }, async (app) => {
	const named = async () => {
		const [git, agent] = [await app.look("[data-panel=git]"), await app.look("[data-panel=agent]")];
		return [[...git.matchAll(/button "\+ (WL-\d+):"/g)].map(([, key]) => key).join(" "), /TICKET COMMITS · (WL-\d+)/i.exec(git)?.[1] ?? "", /button "Leave out (WL-.*?)"/.exec(agent)?.[1] ?? ""];
	};
	const names = async (...wanted: [box: string, commits: string, agent: string]) => {
		let now: string[] = [];
		await app.until(() => `the three say ${wanted.join(", ")}. They say ${now.join(", ")}`, async () => Bun.deepEquals((now = await named()), wanted));
	};
	const activeIs = async (key: string) => {
		await app.command("Ticket: Switch active working ticket…");
		await app.type(key);
		await app.keys("enter");
	};
	await app.click("Agent");
	await app.keys("mod+alt+g");
	// WL-7 is in progress, and nothing of what has changed is for it.
	await names("WL-8", "WL-8", "WL-8");
	await activeIs("WL-7");
	await names("WL-8 WL-7", "WL-8", "WL-8 (active: WL-7)");
	// "Ticket commits" can list those of the active one as well.
	await app.click("Ticket commits");
	await app.click("Active ticket (WL-7)");
	await names("WL-8 WL-7", "WL-7", "WL-8 (active: WL-7)");
	await app.click("At hand (WL-8)");
	await activeIs("WL-8");
	await names("WL-8", "WL-8", "WL-8");
	// It is delivered and closed: the next question is not about it.
	writeFileSync(app.path("docs/tickets/WL-8.md"), DRY.replace("in progress", "done"));
	app.git("commit", "-q", "-a", "-m", "WL-8: A dry well is marked");
	await names("", "WL-8", "");
	await activeIs("WL-7");
	await names("", "WL-7", "WL-7");
	// Chosen for a question on purpose, it goes along, closed as it is.
	await app.click("Context");
	await app.click("Ticket WL-7…");
	await app.type("WL-8");
	await app.keys("enter");
	await names("", "WL-7", "WL-8");
}));

test("in the list of branches the number of a commit leads to that commit, and a name that no branch has to a new branch of that name", inApp({ files: WELLS, git: true, before: (folder, git) => {
	git("checkout", "-q", "-b", "floods");
	writeFileSync(join(folder, "docs/floods.md"), "# Floods\n");
	git("add", "-A");
	git("commit", "-q", "-m", "WL-7: The floods of spring");
	git("checkout", "-q", "main");
	git("tag", "R2026.11");
} }, async (app) => {
	const floods = app.git("rev-parse", "floods");
	const goTo = async (words: string) => {
		await app.command("Git: Switch Branch…");
		await app.sees("Switch Git branch (current: ");
		await app.type(words);
		await app.keys("enter");
	};
	await goTo(floods.slice(0, 9));
	await app.sees(/Switch to a tag or commit[^]*option "WL-7: The floods of spring/, "[role=dialog]");
	await app.keys("enter");
	await app.until("that commit is checked out", () => app.git("rev-parse", "HEAD") === floods && app.git("branch", "--show-current") === "");
	await goTo("WL-7 high water");
	await app.sees('textbox "Name of the new branch" (= "WL-7-high-water"');
	await app.keys("enter");
	await app.until("the branch is there", () => app.git("branch", "--show-current") === "WL-7-high-water");
	expect(app.git("rev-parse", "HEAD")).toBe(floods);
	// A tag's name leads to what it was put on, and to no branch that is called the same.
	await goTo("r2026.11");
	await app.sees(/Switch to a tag or commit[^]*option "R2026\.11/, "[role=dialog]");
	await app.keys("enter");
	await app.until("the tag is checked out", () => app.git("rev-parse", "HEAD") === app.git("rev-parse", "main") && app.git("branch", "--show-current") === "");
	expect(app.git("for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n")).toEqual(["WL-7-high-water", "floods", "main"]);
}));
