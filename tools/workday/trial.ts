// What the agent does by itself: nobody helps, nobody mends. The same clicks each time take the tickets in and ask for
// one after the other; then what it built is judged. It says what a change of the app, a model or a setting is worth,
// which a developer's day cannot: there every developer does something else.
//
//   bun tools/workday/trial.ts <project> <folder> --app <copy> [--reasoning off] [--most 240] [--tickets 4] [--model provider/model]
//
// --most: how many seconds a ticket may take before it is stopped. --tickets: only the first so many. The numbers go
// to log/trial.json. What is set beside each other runs at the same time, so that the model is as busy for both.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { judgeDay } from "./judge";
import { readRecord } from "./report";

const rest = process.argv.slice(2);
const option = (name: string, otherwise = "") => {
	const at = rest.indexOf(`--${name}`);
	return at >= 0 ? rest.splice(at, 2)[1]! : otherwise;
};
const most = Number(option("most", "240"));
const first = Number(option("tickets", "99"));
const reasoning = option("reasoning");
const model = option("model");
const app = option("app");
const [project, where] = rest;
if (!project || !where || !app) {
	console.log(readFileSync(import.meta.path, "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n"));
	process.exit(1);
}
const folder = resolve(where);
const begun = Bun.spawnSync([process.execPath, join(import.meta.dir, "day.ts"), "start", project, folder, "--app", app, "--by", `trial${reasoning ? ` ${reasoning}` : ""}`, ...(reasoning ? ["--reasoning", reasoning] : []), ...(model ? ["--model", model] : [])]);
if (begun.exitCode !== 0) throw new Error(begun.stderr.toString());

const port = readFileSync(join(folder, "log/port"), "utf8");
const day = async (...words: string[]) => (await fetch(`http://127.0.0.1:${port}`, { method: "POST", body: JSON.stringify(words), signal: AbortSignal.timeout(1_000_000) })).text();
/** Clicks what says so, once it is there. */
const click = async (what: string, number?: RegExp) => {
	for (let i = 0; i < 60; i++) {
		const target = number ? (await day("look")).match(number)?.[1] : what;
		const said = target ? await day("click", target) : "Nothing";
		if (!/^(Nothing|\d+ things)/.test(said)) return said;
		await Bun.sleep(250);
	}
	throw new Error(`There was nothing to click: ${what}`);
};
const AGENT = /\[(\d+)\] button "Agent" \{Agent/;

try {
	await click("Set up project");
	await day("wait", "will be created", "10");
	await day("key", "enter");
	await day("wait", "Created .ssl-studio", "10");
	await day("wait", "1");
	// Setting up may have opened it, and a second click shuts it.
	if (!(await day("look")).includes("New document, export")) await click("Docs");
	await click("New document, export, import, or update the catalogs");
	await click("Import tickets…");
	await day("wait", "its path in this folder", "10");
	await day("type", "_inbox/jira-export.csv");
	await day("key", "enter");
	await click("Import as ticket folders");
	await day("wait", "4 new.", "20");
	await click("Agent", AGENT);

	const tickets = readdirSync(join(folder, project, "docs/tickets")).filter((n) => /^[A-Z]+-\d+$/.test(n)).sort().slice(1, 1 + first);
	const turns: { ticket: string; seconds: number; stopped: boolean }[] = [];
	for (const ticket of tickets) {
		if (turns.length) await click("New conversation");
		await click("Question for the agent");
		await day("type", `Build ${ticket}. The tables are in _inbox/dba-tables.sql, and scripts go to src/<Category>/<Name>.`);
		const at = Date.now();
		await day("key", "ctrl+enter");
		// In parts: a request without a word for five minutes is given up by Bun, whatever its signal says.
		let stopped = true;
		for (let left = most; stopped && left > 0; left -= 60) stopped = /still at work/.test(await day("wait", "agent", String(Math.min(left, 60))));
		if (stopped) {
			await click("Stop");
			await day("wait", "agent", "20");
		}
		turns.push({ ticket, seconds: Math.round((Date.now() - at) / 1000), stopped });
		// Saved as it is, also when it is not finished: that is what the developer would have.
		await day("key", "ctrl+alt+s");
		await day("wait", "1");
	}
	const judged = await judgeDay(folder);
	const [, held, asked] = judged.match(/(\d+) of (\d+) things/)!;
	const models = readRecord(folder).filter((e) => e.kind === "model") as any[];
	const sum = (key: string) => models.reduce((n, m) => n + (m[key] ?? 0), 0);
	const calls = models.flatMap((m) => m.called as string[]);
	const files = Bun.spawnSync(["find", join(folder, project, "src"), "-type", "f", "-not", "-name", "INDEX.md"]).stdout.toString().split("\n").filter(Boolean).length;
	const out = { project, app: existsSync(join(app, "VERSION")) ? readFileSync(join(app, "VERSION"), "utf8").trim() : "", reasoning: reasoning || "as the app chooses", held: Number(held), asked: Number(asked), files, seconds: turns.reduce((n, t) => n + t.seconds, 0), turns, requests: models.length, tokensOut: sum("tokensOut"), thoughtChars: sum("thoughtChars"), calls: Object.fromEntries([...new Set(calls)].sort().map((c) => [c, calls.filter((x) => x === c).length])) };
	writeFileSync(join(folder, "log/trial.json"), `${JSON.stringify(out, null, 1)}\n`);
	console.log(JSON.stringify(out));
} finally {
	await day("stop").catch(() => {});
}
