// What the record of a day says, beside what the developer wrote down. The numbers come from the browser, the app's own
// calls and the relay to the model, so a ledger that says "quick" or "no trouble" can be held against them.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Entry } from "./day";

export const readRecord = (folder: string): Entry[] =>
	readFileSync(join(folder, "log/record.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

const minutes = (ms: number) => `${(ms / 60_000).toFixed(1)} min`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
export const middle = (list: number[]) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]! : 0);
const tally = (list: string[]) => [...list.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);

/** What a day comes to, in numbers that can be held against another's. */
export function numbers(folder: string): Record<string, string | number> {
	const day = JSON.parse(readFileSync(join(folder, "log/day.json"), "utf8"));
	const all = readRecord(folder) as any[];
	const of = (kind: string) => all.filter((e) => e.kind === kind);
	const asks = of("call").filter((c) => c.method === "agent" && c.what === "ask");
	const notes = of("note");
	const judged = existsSync(join(folder, "log/judged.md")) ? /^(\d+) of (\d+)/m.exec(readFileSync(join(folder, "log/judged.md"), "utf8")) : null;
	const model = of("model");
	return {
		project: day.project,
		developer: day.by,
		"holds when run": judged ? `${judged[1]} of ${judged[2]}` : "not judged",
		"events taken in": of("event").length,
		minutes: Math.round((all[all.length - 1]?.t ?? 0) / 60_000),
		steps: of("act").length,
		"steps that hit nothing": of("miss").length,
		"typed into code": of("act").filter((a) => (a.what === "type" || a.what === "paste") && /code editor/.test(a.into)).reduce((n, a) => n + a.chars, 0),
		"agent turns": asks.length,
		"agent turns failed": asks.filter((a) => a.error).length,
		"minutes in the agent": Number((asks.reduce((n, a) => n + a.ms, 0) / 60_000).toFixed(1)),
		"middle turn, seconds": Math.round(middle(asks.map((a) => a.ms)) / 1000),
		"requests to a turn": asks.length ? Number((model.length / asks.length).toFixed(1)) : 0,
		"notices, errors": `${of("notice").length}, ${of("notice").filter((n) => n.text.startsWith("ERROR")).length}`,
		"ledger 3 / 2 / 1": [3, 2, 1].map((w) => notes.filter((n) => n.weight === w && n.sort !== "good").length).join(" / "),
	};
}

/** Days beside each other, a line for each number. */
export function compare(folders: string[]): string {
	const days = folders.map(numbers);
	const rows = Object.keys(days[0] ?? {}).map((name) => [name, ...days.map((d) => String(d[name]))]);
	const wide = (rows[0] ?? []).map((_, at) => Math.max(...rows.map((r) => r[at]!.length)));
	return rows.map((r) => r.map((cell, at) => cell.padEnd(wide[at]!)).join("  ").trimEnd()).join("\n");
}

export function report(folder: string): string {
	const day = JSON.parse(readFileSync(join(folder, "log/day.json"), "utf8"));
	const all = readRecord(folder);
	const of = (kind: string) => all.filter((e) => e.kind === kind) as any[];
	const acts = of("act");
	const model = of("model");
	const asks = of("call").filter((c) => c.method === "agent" && c.what === "ask");
	const calls = of("call").filter((c) => !(c.method === "agent" && c.what === "ask"));
	const typed = (into: RegExp) => acts.filter((a) => (a.what === "type" || a.what === "paste") && into.test(a.into)).reduce((n, a) => n + a.chars, 0);
	const out = [`# ${day.project}, by ${day.by}`, "", `App ${day.version}; agent's model ${day.model}. ${minutes(all[all.length - 1]?.t ?? 0)} from the first look to the last step.`, "", "## The hand", ""];
	out.push(`- ${acts.length} steps: ${tally(acts.map((a) => a.what)).map(([w, n]) => `${n} ${w}`).join(", ")}; ${of("look").length} looks, ${of("shot").length} pictures.`);
	out.push(`- ${of("miss").length} steps that hit nothing.`);
	for (const [text, n] of tally(of("miss").map((m) => m.text)).slice(0, 8)) out.push(`  - ${n}x ${text.slice(0, 200)}`);
	out.push(`- Typed or pasted: ${typed(/code editor/)} characters into code, ${typed(/document editor/)} into documents, ${typed(/terminal/)} into the terminal.`);
	out.push(`- ${acts.filter((a) => a.editors === 0).length} steps ended with no editor in sight, ${acts.filter((a) => a.keyboard === "nothing").length} with the keyboard nowhere, ${acts.filter((a) => a.dialogs).length} with something open in front.`);
	out.push("", "## The agent", "");
	const failed = asks.filter((a) => a.error);
	out.push(`- ${asks.length} turns, ${minutes(asks.reduce((n, a) => n + a.ms, 0))} in all; middle ${seconds(middle(asks.map((a) => a.ms)))}, longest ${seconds(Math.max(0, ...asks.map((a) => a.ms)))}. ${failed.length} failed.`);
	for (const a of failed) out.push(`  - ${a.error.slice(0, 200)}`);
	out.push(`- ${model.length} requests to the model: ${model.reduce((n, m) => n + (m.tokensIn ?? 0), 0)} tokens in, ${model.reduce((n, m) => n + (m.tokensOut ?? 0), 0)} out; ${model.filter((m) => m.status !== 200).length} not answered.`);
	out.push(`- Tools it called: ${tally(model.flatMap((m) => m.called)).map(([w, n]) => `${n} ${w}`).join(", ") || "none"}.`);
	out.push("", "## The app", "");
	out.push(`- ${of("notice").length} notices, ${of("notice").filter((n) => n.text.startsWith("ERROR")).length} of them errors.`);
	for (const [text, n] of tally(of("notice").map((x) => x.text)).slice(0, 14)) out.push(`  - ${n}x ${text.slice(0, 220)}`);
	const wrong = tally(calls.filter((c) => c.error).map((c) => `${c.method}: ${c.error.slice(0, 220)}`));
	out.push(`- ${wrong.reduce((n, [, x]) => n + x, 0)} calls to the backend or the language server were refused.`);
	for (const [text, n] of wrong.slice(0, 12)) out.push(`  - ${n}x ${text}`);
	const crashed = tally([...of("exception"), ...of("console")].map((x) => x.text.split("\n")[0]!.slice(0, 240)));
	out.push(`- ${crashed.reduce((n, [, x]) => n + x, 0)} errors in the page.`);
	for (const [text, n] of crashed.slice(0, 10)) out.push(`  - ${n}x ${text}`);
	const slow = calls.filter((c) => c.ms > 1000 && !/^(terminal|agent)/.test(c.method)).sort((a, b) => b.ms - a.ms);
	out.push(`- ${slow.length} calls took over a second${slow.length ? `: ${slow.slice(0, 8).map((c) => `${c.method} ${seconds(c.ms)}`).join(", ")}` : ""}.`);
	const stills = acts.filter((a) => a.what === "click" || a.what === "key").map((a) => a.still);
	out.push(`- After a click or a key the page was still in ${middle(stills)} ms (middle); ${stills.filter((s) => s > 1000).length} took over a second.`);
	const stood = acts.flatMap((a) => (a.stood ?? []).map((ms: number) => ({ ms, what: a.what }))).sort((a, b) => b.ms - a.ms);
	out.push(`- ${stood.length} times the window answered nothing for 0.1 s or more${stood.length ? `: ${stood.slice(0, 8).map((s) => `${(s.ms / 1000).toFixed(2)} s at a ${s.what}`).join(", ")}` : ""}.`);
	out.push("", "## The ledger", "");
	for (const n of of("note").sort((a, b) => b.weight - a.weight || a.t - b.t)) out.push(`- **${n.weight} ${n.sort}** at ${minutes(n.t)}, ${n.goal}: ${n.text}`);
	if (!of("note").length) out.push("Nothing was written down.");
	const judged = join(folder, "log/judged.md");
	if (existsSync(judged)) out.push("", readFileSync(judged, "utf8").trim());
	return `${out.join("\n")}\n`;
}
