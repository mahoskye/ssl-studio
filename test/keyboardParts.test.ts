// The walk through the app that asks where the keyboard is (ADR 0121) is split into files, so that they run side by side.
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GROUPS, LEFT_OUT, walkedIn } from "./runningKeyboardParts";

test("every group of parts has a file that walks through it, and nothing is left out of a part that there is not", () => {
	expect(Object.keys(GROUPS).filter((name) => !existsSync(join(import.meta.dir, walkedIn(name))))).toEqual([]);
	const parts = Object.values(GROUPS).flatMap((group) => group.parts.map((part) => part.name));
	expect(LEFT_OUT.filter((each) => !parts.includes(each.part))).toEqual([]);
	expect(parts.filter((name, i) => parts.indexOf(name) !== i)).toEqual([]);
});

test("on GitHub each system has every test: in one job or in parts that have them all", async () => {
	const root = join(import.meta.dir, "..");
	const files = async (...how: string[]) => (await new Response(Bun.spawn([process.execPath, "scripts/test.ts", ...how, "--list"], { cwd: root }).stdout).text()).trim().split(/\r?\n/);
	const build = readFileSync(join(root, ".github/workflows/build.yml"), "utf8");
	const others = await files("--no-walks");
	expect(others.filter((name) => name.startsWith("running.keyboard-"))).toEqual([]);
	// Each job has the steps that it is there for, and a step does the part of its job.
	const { steps } = (Bun.YAML.parse(build) as { jobs: { build: { steps: { name?: string; id?: string; if?: string; run?: string }[] } } }).jobs.build;
	const step = (name: string) => steps.filter((each) => each.name === name).map((each) => [each.id, each.if, each.run]);
	expect(step("Type check")).toEqual([["check", "${{ !matrix.breaks && !matrix.walks }}", "hutch run check"]]);
	expect(step("Tests")).toEqual([[undefined, "${{ !cancelled() && steps.check.conclusion != 'skipped' }}", "bun scripts/test.ts ${{ !startsWith(github.ref_name, 'mac-check/') && '--no-walks' || '' }} ${{ matrix.tests && format('--part {0}', matrix.tests) || '' }}"]]);
	expect(step("Walks")).toEqual([[undefined, "${{ matrix.walks }}", "bun scripts/test.ts --walks --part ${{ matrix.walks }}"]]);
	const all = readdirSync(import.meta.dir).filter((name) => name.endsWith(".test.ts")).sort();
	for (const os of ["windows", "ubuntu", "macos"]) {
		const parts = (kind: string) => [...build.matchAll(new RegExp(`"os": "${os}-latest", "${kind}": "([^"]+)"`, "g"))].map(([, part]) => part!);
		const walks = (await Promise.all(parts("walks").map((part) => files("--walks", "--part", part)))).flat();
		const rest = parts("tests").length ? (await Promise.all(parts("tests").map((part) => files("--no-walks", "--part", part)))).flat() : others;
		if (!parts("tests").length) expect(build).toContain(`{"os": "${os}-latest"}`);
		expect([...rest, ...walks].sort()).toEqual(all);
	}
	// Every break has its job, and no more jobs are asked for than GitHub runs at a time: those beyond it wait.
	const breaks = [...build.matchAll(/"breaks": "(\d+)\/(\d+)"/g)].map(([, part, of]) => [Number(part), Number(of)]);
	expect(breaks).toEqual(breaks.map((_, i) => [i + 1, breaks.length]));
	const jobs = [...build.matchAll(/\{"os": "(\w+)-latest"/g)].map(([, os]) => os).slice(1);
	expect([breaks.length > 0, jobs.length <= 20, jobs.filter((os) => os === "macos").length <= 5]).toEqual([true, true, true]);
});

test("a run in which no test is left is no run that passed", () => {
	const run = Bun.spawnSync([process.execPath, "scripts/test.ts", "--no-walks", "running.keyboard-"], { cwd: join(import.meta.dir, "..") });
	expect([run.exitCode, run.stderr.toString().trim()]).toEqual([1, "No test file is left to run."]);
});
