// The tool for working days (tools/workday, ADR 0077), as far as it goes without the SSL runner: what the runner is needed
// for is proven by `bun tools/workday/judge.ts --prove`.
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCsv } from "../src/shared/csv";
import { APPS, runHere, takenIn, testsFor } from "../scripts/check";
import { ticketsFromTable } from "../src/shared/ticketImport";
import { keyFor, parseCombo } from "../tools/workday/browser";
import { brief, clock, KNOWS, projectInfo, projects, type Knows } from "../tools/workday/day";
import { outside, usesIn } from "../tools/workday/honest";
import { differs, type Check, type Fault } from "../tools/workday/judge";
import { isSql, scriptsIn } from "../tools/workday/lims";
import { connectionFor, opencodeConfig, readStream, startRelay, type ModelTurn } from "../tools/workday/relay";
import { numbers } from "../tools/workday/report";
import { begin, due, found, later, MOST, next, say, STAGES } from "../tools/workday/round";

const root = join(import.meta.dir, "..");
const kit = (project: string, ...path: string[]) => join(root, "tools/workday/projects", project, ...path);
const scratch = mkdtempSync(join(tmpdir(), "workday-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("the projects", () => {
	test("there are three to choose from", () => expect(projects()).toEqual(["analyzer-dcu", "cold-store", "section-report"]));

	for (const project of projects()) {
		const papers = readdirSync(kit(project, "papers"));
		const read = (...path: string[]) => readFileSync(kit(project, ...path), "utf8");
		const exports = [["papers", "jira-export.csv"], ["later", "jira-export-2.csv"]] as const;

		test(`${project}: the app takes its tickets in, tied to their epic and with criteria to tick`, () => {
			for (const at of exports) {
				const { tickets } = ticketsFromTable(parseCsv(read(...at)));
				expect(tickets.length).toBe(4);
				const [epic, ...stories] = tickets;
				for (const story of stories) {
					expect(story!.parent).toBe(epic!.key);
					expect(story!.acceptanceCriteria ?? "").toMatch(/^- \S/);
				}
			}
		});

		test(`${project}: its tables and rows go into a database`, () => {
			const db = new Database(":memory:");
			db.exec(`${read("papers", "dba-tables.sql")}\n${read("papers", "dba-seed.sql")}`);
			expect((db.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number }).n).toBeGreaterThan(2);
			db.close();
		});

		test(`${project}: what happens on the way has its papers`, () => {
			const later = readdirSync(kit(project, "later"));
			expect(projectInfo(project).events.flatMap((e) => e.papers).toSorted()).toEqual(later.toSorted());
			for (const paper of later) expect(papers).not.toContain(paper);
		});

		test(`${project}: every check has a fault that proves it, and asks only for names the papers give`, async () => {
			const { checks, faults } = (await import(kit(project, "checks.ts"))) as { checks: Check[]; faults: Fault[] };
			const ids = checks.map((c) => c.id);
			expect(new Set(ids).size).toBe(ids.length);
			// One that an event does away with is not asked of the reference, which is as the day ends.
			expect(checks.filter((c) => c.until === undefined && !faults.some((f) => f.noticedBy === c.id)).map((c) => c.id)).toEqual([]);
			expect(faults.filter((f) => !ids.includes(f.noticedBy))).toEqual([]);
			const scripts = scriptsIn(kit(project, "reference"));
			for (const f of faults) expect(readFileSync(scripts.find((s) => `${s.name}${s.kind}` === f.file)!.path, "utf8")).toContain(f.find);

			const said = [...papers.map((p) => read("papers", p)), ...readdirSync(kit(project, "later")).map((p) => read("later", p))].join("\n");
			for (const s of scripts) expect(said).toContain(`${s.category}.${s.name}`);
			const asked = readFileSync(kit(project, "checks.ts"), "utf8").match(/"[A-Z]+(?:_[A-Z]+)+"/g) ?? [];
			for (const word of new Set(asked.map((w) => w.slice(1, -1)))) expect(said).toContain(word);
		});
	}
});

describe("the developer's brief", () => {
	test("each says one kind of knowledge, and has no place left to fill in", () => {
		for (const knows of Object.keys(KNOWS) as Knows[]) {
			const text = brief("/scratch/day-1", knows);
			expect(text).toContain("/scratch/day-1/day help");
			expect(Object.values(KNOWS).filter((name) => text.includes(`**${name}.**`))).toEqual([KNOWS[knows]]);
			expect(text.match(/<(?:folder|repository|\d+|Do not[^>]*)>/g)).toBeNull();
			expect(text.includes("Do not look for the source code")).toBe(knows !== "old-hand");
		}
	});
});

describe("the time a day has", () => {
	const min = 60_000;
	test("the brief says as many minutes as the day has", () => expect(brief("/scratch/day-1", "regular", 30)).toContain("and 30 minutes."));
	test("near the end each answer says what is left, and after it only the ledger is open", () => {
		expect(clock("click", 34.9 * min, 45)).toBe("");
		expect(clock("click", 35 * min, 45)).toStartWith("10 minutes left: ");
		expect(clock("click", 44.5 * min, 45)).toStartWith("1 minute left: ");
		expect(() => clock("click", 45 * min, 45)).toThrow("The 45 minutes of this day are over.");
		expect(() => clock("work", 90 * min, 45)).toThrow("are over");
		expect([clock("note", 45 * min, 45), clock("stop", 45 * min, 45)]).toEqual(["", ""]);
	});
});

describe("a round", () => {
	const min = 60_000;
	test("takes two hours, and has each stage once", () => {
		expect(STAGES.reduce((sum, each) => sum + each.minutes, 0)).toBe(120);
		const round = begin(0);
		for (const _ of STAGES) next(round, 0);
		expect(round.stages.map((each) => each.name)).toEqual(["app", "mend", "read", "settle", "ship"]);
		expect(() => next(round, 0)).toThrow("This round is over");
		expect(() => found(round, 1, "one more")).toThrow("belongs to the next one");
	});

	test("mends the ten worst of the days, and puts the others off", () => {
		const round = begin(0);
		for (let i = 1; i <= 9; i++) found(round, 3, `a detour ${i}`);
		found(round, 2, "a task blocked");
		found(round, 1, "work lost");
		next(round, 0);
		found(round, 1, "seen while mending");
		expect(due(round).map((each) => each.n)).toEqual([11, 10, 1, 2, 3, 4, 5, 6, 7, 8]);
		expect(due(round).length).toBe(MOST);
		expect(later(round).map((each) => each.text)).toEqual(["a detour 9", "seen while mending"]);
	});

	test("does not go out with what its own change brought in, and is not held up by what is older", () => {
		const round = begin(0);
		next(round, 0);
		next(round, 0);
		found(round, 1, "an old fault");
		const own = found(round, 2, "brought in", true);
		found(round, 3, "a small one", true);
		next(round, 0);
		expect(due(round)).toEqual([own]);
		expect(() => next(round, 0)).toThrow("what it brought in: 2.");
		own.gone = true;
		expect(next(round, 0).stages.at(-1)!.name).toBe("ship");
		expect(later(round).map((each) => each.n)).toEqual([1, 3]);
	});

	test("says how long each stage took, and when to stop", () => {
		const round = begin(0);
		expect(say(round, 45 * min)).toContain("app: Up to three developers");
		expect(say(round, 50 * min)).toContain("app is 5 min over its time. Leave what is not done, and go on: next.");
		next(round, 50 * min);
		expect(say(round, 60 * min)).toContain("app      50 of 45 min  over\nmend     10 of 35 min\nround    60 of 120 min");
	});
});

describe("what is checked of a change", () => {
	const tests = [
		{ path: "test/a.test.ts", text: "", takesIn: new Set(["src/view/keys.ts"]) },
		{ path: "test/b.test.ts", text: 'read("src/view/panels/Debug.tsx")', takesIn: new Set<string>() },
		{ path: "test/running.c.test.ts", text: "", takesIn: new Set(["test/runningApp.ts"]) },
		{ path: "test/d.test.ts", text: 'new Bun.Glob("**/*.{md,markdown}")', takesIn: new Set<string>() },
	];
	const of = (...changed: string[]) => testsFor(changed, tests, [{ file: "src/bun/git.ts", test: "test/running.c.test.ts" }]);
	test("are the tests that take the file in, name it, hold a break of it, or are changed themselves", () => {
		expect(of("src/view/keys.ts")).toEqual(["test/a.test.ts"]);
		expect(of("src/view/panels/Debug.tsx")).toEqual(["test/b.test.ts"]);
		expect(of("src/bun/git.ts", "test/a.test.ts")).toEqual(["test/a.test.ts", "test/running.c.test.ts"]);
		expect(of("test/runningApp.ts")).toEqual(["test/running.c.test.ts"]);
		expect(of("docs/qa/WORKDAY.md")).toEqual(["test/d.test.ts"]);
		expect(of("src/view/unheard.ts")).toEqual([]);
	});
	test("the running app's tests are the changed ones first, then those that hold the most, and the walks are left", () => {
		const apps = Array.from({ length: APPS + 2 }, (_, i) => `test/running.${String(i).padStart(2, "0")}.test.ts`);
		const held = apps.flatMap((test, i) => Array.from({ length: i + 1 }, () => ({ file: "src/a.ts", test })));
		const mine = ["test/a.test.ts", ...apps, "test/running.keyboard-home.test.ts", "test/running.stands-on-it.test.ts"];
		// The last two hold nothing of it. Of the others the first was changed, so the second and the third have to wait.
		const { here, left } = runHere(mine, ["src/a.ts", apps[0]!], held);
		expect(here).toEqual(["test/a.test.ts", apps[0]!, ...apps.slice(3)]);
		expect(left).toEqual([apps[1]!, apps[2]!, "test/running.keyboard-home.test.ts", "test/running.stands-on-it.test.ts"]);
		expect(runHere(["test/running.keyboard-home.test.ts"], ["test/running.keyboard-home.test.ts"], []).left).toEqual([]);
	});
	test("a file is taken in through others too, and a ring of them ends", () => {
		const imports: Record<string, string[]> = { a: ["b"], b: ["c", "a"], c: [] };
		expect([...takenIn("a", (path) => imports[path]!)].sort()).toEqual(["a", "b", "c"]);
	});
});

describe("keys", () => {
	test("a character is typed with the key that writes it", () => {
		expect(keyFor(":")).toMatchObject({ code: "Semicolon", shift: true, text: ":" });
		expect(keyFor("A")).toMatchObject({ code: "KeyA", shift: true, text: "A" });
		expect(keyFor("7")).toMatchObject({ code: "Digit7", shift: false });
		expect(keyFor("é")).toBeNull();
	});
	test("a shortcut writes nothing, and with Shift its letter is the capital", () => {
		expect(parseCombo("ctrl+shift+p")).toMatchObject({ modifiers: 10, key: { key: "P", code: "KeyP", text: undefined } });
		expect(parseCombo("f12")).toMatchObject({ modifiers: 0, key: { key: "F12" } });
		expect(() => parseCombo("hyper+x")).toThrow("not a modifier");
	});
});

describe("the relay", () => {
	const config = join(scratch, "opencode.json");
	const seen: { authorization: string | null; model: string }[] = [];
	const model = Bun.serve({
		port: 0,
		async fetch(req) {
			seen.push({ authorization: req.headers.get("authorization"), model: ((await req.json()) as any).model });
			return new Response('data: {"choices":[{"delta":{"content":"he"}}]}\n\ndata: {"choices":[{"delta":{"content":"llo"}}],"usage":{"prompt_tokens":7,"completion_tokens":2}}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
		},
	});
	writeFileSync(config, `{ // the user's own\n "provider": { "mine": { "options": { "baseURL": "http://127.0.0.1:${model.port}/", "apiKey": "a-secret" }, "models": { "small": { "tool_call": true }, "dear": {} } } } }`);
	afterAll(() => void model.stop(true));

	test("lets one model through with the user's key, refuses the rest, and keeps what was said", async () => {
		const turns: ModelTurn[] = [];
		const relay = startRelay(connectionFor("mine/small", config), join(scratch, "model"), (turn) => turns.push(turn));
		const ask = (name: string) => fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model: name, messages: [{ role: "user", content: "hi" }] }) });
		expect((await ask("dear")).status).toBe(403);
		expect(seen).toEqual([]);
		const answer = await ask("small");
		expect(await answer.text()).toContain("[DONE]");
		expect(seen).toEqual([{ authorization: "Bearer a-secret", model: "small" }]);
		for (let i = 0; i < 500 && !turns.length; i++) await Bun.sleep(10);
		expect(turns[0]).toMatchObject({ status: 200, tokensIn: 7, tokensOut: 2, textChars: 5 });
		expect(readFileSync(turns[0]!.file, "utf8")).not.toContain("a-secret");
		await relay.stop(true);
	});
	test("the app is given no key", () => {
		const given = JSON.stringify(opencodeConfig(connectionFor("mine/small", config), 1234));
		expect(given).not.toContain("a-secret");
		expect(given).not.toContain("dear");
	});
	test("the pieces of a tool call come together", () => {
		const said = readStream('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"editor_edit","arguments":"{\\"a\\""}}]}}]}\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":":1}"}}]}}]}\n');
		expect(said.calls).toEqual([{ name: "editor_edit", args: '{"a":1}' }]);
	});
});

describe("whether a developer kept to the screen", () => {
	const day = "/scratch/day-1";
	const bash = (command: string) => outside([{ tool: "Bash", what: command }], day, "newcomer").length;
	test("the day's own command is, whatever is written with it", () => {
		expect(bash(`${day}/day look | head -40`)).toBe(0);
		expect(bash(`D=${day}/day; $D click "Save" && $D type "see /etc/passwd; rm -rf x"`)).toBe(0);
		expect(bash(`${day}/day look && sleep 5\n${day}/day shot`)).toBe(0);
	});
	test("any other way in is not", () => {
		expect(bash(`cat ${day}/log/record.jsonl`)).toBe(1);
		expect(bash("cat tools/workday/projects/cold-store/checks.ts")).toBe(1);
		expect(bash(`${day}/day look; cp a.ssl ${day}/cold-store/src/`)).toBe(1);
		expect(outside([{ tool: "Read", what: `${day}/cold-store/src/A.ssl` }, { tool: "Read", what: `${day}/log/shots/001.png` }], day, "newcomer").length).toBe(1);
	});
	test("a folder of Windows is the same one with either slash", () => {
		const there = String.raw`C:\scratch\day-1`;
		const uses = [
			{ tool: "Bash", what: "C:/scratch/day-1/day look | head -40" },
			{ tool: "Bash", what: String.raw`"C:\scratch\day-1\day" look` },
			{ tool: "Read", what: String.raw`C:\scratch\day-1\brief.md` },
			{ tool: "Read", what: String.raw`C:\scratch\day-1\log\shots\001.png` },
		];
		expect(outside(uses, there, "newcomer")).toEqual([]);
		const wrong = [{ tool: "Bash", what: "tail C:/scratch/day-1/log/record.jsonl" }, { tool: "Read", what: String.raw`C:\scratch\day-1\log\record.jsonl` }];
		expect(outside(wrong, there, "newcomer")).toEqual(wrong);
	});
	test("a guide is for the one who is said to know it", () => {
		const guide = [{ tool: "Read", what: "/repo/docs/UI-DESIGN.md" }];
		expect([outside(guide, day, "old-hand").length, outside(guide, day, "newcomer").length]).toEqual([0, 1]);
	});
	test("a transcript is read for its tools", () => {
		expect(usesIn('{"message":{"content":[{"type":"text","text":"x"},{"type":"tool_use","name":"Read","input":{"file_path":"/a"}}]}}\nnot json\n')).toEqual([{ tool: "Read", what: "/a" }]);
	});
});

describe("judging", () => {
	test("a date and time is the same however it is written, a number is not its text", () => {
		expect(differs("x", ["2027-03-02T09:30:00", 1], ["2027-03-02 09:30:00", 1.0])).toBeUndefined();
		expect(differs("x", "1", 1)).toContain("and not");
	});
	test("an SQL data source is told from an SSL one that runs SQL", () => {
		expect(isSql("-- the samples\nSELECT 1")).toBe(true);
		expect(isSql(':PARAMETERS s := "";\n:RETURN SQLExecute("SELECT 1");')).toBe(false);
		// The usual form of a SQL one: the judge took it for SSL, and failed what was right.
		const sql = ':PARAMETERS s := "", n := 5;\n\nSELECT A FROM T WHERE A = @s';
		for (const head of ["", "/* Rows of T;\n", "/* Rows; of T */\n", "/****\nRows\n****/;\n", "-- rows\n"]) expect([head, isSql(head + sql)]).toEqual([head, true]);
		expect(isSql(':PARAMETERS s := "a;b";\n:DECLARE a;\nselect := 1;')).toBe(false);
	});
	test("a day comes to numbers", () => {
		const folder = mkdtempSync(join(scratch, "day-"));
		mkdirSync(join(folder, "log"));
		writeFileSync(join(folder, "log/day.json"), JSON.stringify({ project: "cold-store", by: "x" }));
		writeFileSync(join(folder, "log/judged.md"), "## What was built, tried\n\n12 of 18 things hold.\n");
		writeFileSync(join(folder, "log/record.jsonl"), [{ t: 0, kind: "act", what: "type", chars: 5, into: "the code editor" }, { t: 1, kind: "miss" }, { t: 60_000, kind: "call", method: "agent", what: "ask", ms: 30_000 }, { t: 60_001, kind: "note", weight: 2, sort: "friction" }].map((e) => JSON.stringify(e)).join("\n"));
		expect(numbers(folder)).toMatchObject({ "holds when run": "12 of 18", minutes: 1, "typed into code": 5, "agent turns": 1, "middle turn, seconds": 30, "ledger 3 / 2 / 1": "0 / 1 / 0" });
	});
});
