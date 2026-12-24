// The tool for working days (tools/workday, ADR 0077), as far as it goes without the SSL runner: what the runner is needed
// for is proven by `bun tools/workday/judge.ts --prove`.
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCsv } from "../src/shared/csv";
import { ticketsFromTable } from "../src/shared/ticketImport";
import { keyFor, parseCombo } from "../tools/workday/browser";
import { brief, KNOWS, projectInfo, projects, type Knows } from "../tools/workday/day";
import { outside, usesIn } from "../tools/workday/honest";
import { differs, type Check, type Fault } from "../tools/workday/judge";
import { isSql, scriptsIn } from "../tools/workday/lims";
import { connectionFor, opencodeConfig, readStream, startRelay, type ModelTurn } from "../tools/workday/relay";
import { numbers } from "../tools/workday/report";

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
		for (let i = 0; i < 100 && !turns.length; i++) await Bun.sleep(10);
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
		Bun.spawnSync(["mkdir", join(folder, "log")]);
		writeFileSync(join(folder, "log/day.json"), JSON.stringify({ project: "cold-store", by: "x" }));
		writeFileSync(join(folder, "log/judged.md"), "## What was built, tried\n\n12 of 18 things hold.\n");
		writeFileSync(join(folder, "log/record.jsonl"), [{ t: 0, kind: "act", what: "type", chars: 5, into: "the code editor" }, { t: 1, kind: "miss" }, { t: 60_000, kind: "call", method: "agent", what: "ask", ms: 30_000 }, { t: 60_001, kind: "note", weight: 2, sort: "friction" }].map((e) => JSON.stringify(e)).join("\n"));
		expect(numbers(folder)).toMatchObject({ "holds when run": "12 of 18", minutes: 1, "typed into code": 5, "agent turns": 1, "middle turn, seconds": 30, "ledger 3 / 2 / 1": "0 / 1 / 0" });
	});
});
