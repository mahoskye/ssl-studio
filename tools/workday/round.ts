// The clock and the list of a round (ADR 0129). A round has five stages, each once and in this order, two hours together.
// The first twelve days had the same rules on paper, and went seventeen times round one of them: here the tool says no.
//
//   bun tools/workday/round.ts start <folder>               begins with the days in the app
//   bun tools/workday/round.ts finding <folder> <1-3> "…"   1 work lost or put wrong, 2 a task blocked or something untrue said, 3 a detour
//          [--ours]                                         brought in by a change of this round
//   bun tools/workday/round.ts next <folder>                ends the stage and begins the next, and says what is to be done in it
//   bun tools/workday/round.ts gone <folder> <number>       a finding is mended, or the change that brought it was taken back
//   bun tools/workday/round.ts say <folder>                 where the round stands
//
// What it keeps is <folder>/round.json, beside the days and outside the repository.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const STAGES = [
	{ name: "app", minutes: 45, says: "Up to three developers work side by side, each on a project that stands ready. Write findings down; mend nothing." },
	{ name: "mend", minutes: 35, says: "Mend what is named here and nothing else, each part of the app in a worktree of its own, side by side. bun scripts/check.ts is the only check. Open the pull request at the end of it: GitHub's run goes on while the change is read." },
	{ name: "read", minutes: 15, says: "One reader for each part of the change, side by side, once. They report 1 and 2 only." },
	{ name: "settle", minutes: 10, says: "For what is named here: one try each. What does not hold then is taken back out of the change, not mended again. Nobody reads it another time." },
	{ name: "ship", minutes: 15, says: "Push once and wait for GitHub's run, with one wait in the background. Meanwhile write what was put off into docs/qa/FINDINGS.md." },
] as const;
export type Stage = (typeof STAGES)[number]["name"];
/** What one round mends. */
export const MOST = 10;

export type Finding = { n: number; rank: 1 | 2 | 3; text: string; stage: Stage; ours: boolean; gone: boolean };
export type Round = { stages: { name: Stage; began: number }[]; ended?: number; findings: Finding[] };

export const begin = (now: number): Round => ({ stages: [{ name: "app", began: now }], findings: [] });
const current = (round: Round) => round.stages.at(-1)!;

export function found(round: Round, rank: number, text: string, ours = false): Finding {
	if (rank !== 1 && rank !== 2 && rank !== 3) throw new Error("A finding is 1 (work lost or put wrong), 2 (a task blocked, or something untrue said) or 3 (a detour or a doubt).");
	if (!text.trim()) throw new Error("Say what was found.");
	if (round.ended !== undefined) throw new Error("This round is over. What is found now belongs to the next one.");
	const finding: Finding = { n: round.findings.length + 1, rank, text: text.trim(), stage: current(round).name, ours, gone: false };
	round.findings.push(finding);
	return finding;
}

/** What is to be done in a stage. In `mend` the worst of the days, ten at most; in `settle` what must not go out with the change. */
export function due(round: Round, stage: Stage = current(round).name): Finding[] {
	if (stage === "mend")
		return round.findings
			.filter((each) => each.stage === "app")
			.toSorted((a, b) => a.rank - b.rank || a.n - b.n)
			.slice(0, MOST);
	// An old fault that a reader comes upon is as old tomorrow: it waits. One that the change brings in does not go out.
	if (stage === "settle") return round.findings.filter((each) => each.ours && each.rank < 3);
	return [];
}

/** What waits for another round. */
export const later = (round: Round): Finding[] => {
	const now = new Set([...due(round, "mend"), ...due(round, "settle")]);
	return round.findings.filter((each) => !each.gone && !now.has(each));
};

export function next(round: Round, now: number): Round {
	if (round.ended !== undefined) throw new Error("This round is over. Another one starts with a folder of its own.");
	const { name } = current(round);
	const open = name === "settle" ? due(round).filter((each) => !each.gone) : [];
	if (open.length) throw new Error(`The change still has what it brought in: ${open.map((each) => each.n).join(", ")}. Mend it, or take that part of the change back out, and say so: gone <number>.`);
	const after = STAGES[STAGES.findIndex((each) => each.name === name) + 1];
	if (after) round.stages.push({ name: after.name, began: now });
	else round.ended = now;
	return round;
}

const minutes = (ms: number) => Math.round(ms / 60_000);

export function say(round: Round, now: number): string {
	const stage = STAGES.find((each) => each.name === current(round).name)!;
	const end = round.ended ?? now;
	const lines = round.stages.map((each, at) => {
		const has = STAGES.find((one) => one.name === each.name)!.minutes;
		const took = minutes((round.stages[at + 1]?.began ?? end) - each.began);
		return `${each.name.padEnd(7)} ${String(took).padStart(3)} of ${has} min${took > has ? "  over" : ""}`;
	});
	lines.push(`round   ${String(minutes(end - round.stages[0]!.began)).padStart(3)} of ${STAGES.reduce((sum, each) => sum + each.minutes, 0)} min`);
	const list = (title: string, of: Finding[]) => (of.length ? ["", title, ...of.map((each) => `  ${each.n}. [${each.rank}] ${each.text}${each.gone ? "  (gone)" : ""}`)] : []);
	if (round.ended !== undefined) return [...lines, ...list("Put off, for docs/qa/FINDINGS.md:", later(round)), ...list("Never mended:", due(round, "mend").filter((each) => !each.gone))].join("\n");
	const over = minutes(now - current(round).began) - stage.minutes;
	return [...lines, "", over > 0 ? `${stage.name} is ${over} min over its time. Leave what is not done, and go on: next.` : `${stage.name}: ${stage.says}`, ...list("To do now:", due(round))].join("\n");
}

if (import.meta.main) {
	const [what, at, ...rest] = process.argv.slice(2);
	try {
		if (!what || !at) throw new Error(readFileSync(import.meta.path, "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n"));
		const file = join(resolve(at), "round.json");
		if (what === "start") {
			if (existsSync(file)) throw new Error("There is a round in this folder already.");
			mkdirSync(resolve(at), { recursive: true });
		} else if (!existsSync(file)) throw new Error(`There is no round in ${at}. Begin one: round.ts start <folder>`);
		const round: Round = what === "start" ? begin(Date.now()) : JSON.parse(readFileSync(file, "utf8"));
		if (what === "finding") {
			const ours = rest.includes("--ours");
			const [rank, ...text] = rest.filter((each) => each !== "--ours");
			console.log(`Finding ${found(round, Number(rank), text.join(" "), ours).n}.`);
		} else if (what === "gone") {
			const finding = round.findings.find((each) => each.n === Number(rest[0]));
			if (!finding) throw new Error(`There is no finding ${rest[0] ?? ""}.`);
			finding.gone = true;
		} else if (what === "next") next(round, Date.now());
		else if (what !== "start" && what !== "say") throw new Error(`There is no command "${what}".`);
		writeFileSync(file, JSON.stringify(round, null, 1));
		if (what !== "finding") console.log(say(round, Date.now()));
	} catch (e) {
		console.error((e as Error).message);
		process.exit(1);
	}
}
