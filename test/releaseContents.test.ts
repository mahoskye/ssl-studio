// What a release is made of (ADR 0065): the commits that name a ticket, and the links. Not what only calls or uses it.
import { describe, expect, test } from "bun:test";
import { docChecks } from "../src/shared/docChecks";
import { assembleDeploymentManifestMarkdown, assembleDeploymentRunbook, evaluateTicketReadiness, readyWord } from "../src/shared/docExport";
import type { DocFile, TicketGitCommit } from "../src/shared/protocol";
import { calledOutside, callsToNothing, changesDatabase, releaseContents, type TicketSource } from "../src/shared/releaseContents";

const FOLDERS = { code: "src", tests: "tests", docs: "docs" };
let clock = 0;
/** A commit, later than those before it. "R a > b" is a file that was renamed. */
const commit = (...files: string[]): TicketGitCommit => {
	clock += 1000;
	return {
		sha: `sha${clock}`,
		shortSha: `s${clock}`,
		time: clock,
		author: "",
		subject: "",
		files: files.map((entry) => {
			const [status, rest] = [entry.slice(0, 1), entry.slice(2)];
			const [from, to] = rest.split(" > ");
			return { status: status === "R" ? "R100" : status, path: to ?? from!, ...(to ? { from } : {}), inWorkspace: true };
		}),
	};
};
const ticket = (key: string, commits: TicketGitCommit[], more: Partial<TicketSource> = {}): TicketSource => ({
	key,
	commits: [...commits].reverse(),
	links: [],
	tests: [],
	...more,
});

describe("what the tickets of a release changed", () => {
	test("a script is in the release because a commit of the ticket changed it, linked or not, and is in it once", () => {
		const shared = commit("M src/Reagents/LotRules.ssl");
		const found = releaseContents(
			[
				ticket("RGT-1", [commit("A src/Reagents/LotRules.ssl", "A src/Reagents/RunLots.ssl", "A tests/RunLotsTests.ssl", "M docs/specs/Check.md"), shared]),
				ticket("RGT-2", [shared], { links: ["src/Reagents/RunLots.ssl", "Reagents.LotRules", "Reagents.LotRules.LastDay"] }),
			],
			["src/Reagents/LotRules.ssl", "src/Reagents/RunLots.ssl", "src/Reagents/Untouched.ssl", "tests/RunLotsTests.ssl", "docs/specs/Check.md"],
			FOLDERS,
		);
		expect(found.scripts).toEqual([
			{ ref: "src/Reagents/LotRules.ssl", kind: "SSL Script", ticket: "RGT-1, RGT-2" },
			{ ref: "src/Reagents/RunLots.ssl", kind: "SSL Script", ticket: "RGT-1, RGT-2" },
		]);
		expect(found.tests).toEqual([{ ref: "tests/RunLotsTests.ssl", ticket: "RGT-1" }]);
		expect(found.unknown).toEqual([]);
	});

	test("a script that is only linked says so, and one that is not in the folder too", () => {
		const found = releaseContents([ticket("RGT-1", [], { links: ["src/A.ssl", "Elsewhere.Script"] })], ["src/A.ssl"], FOLDERS);
		expect(found.scripts).toEqual([
			{ ref: "src/A.ssl", kind: "SSL Script", ticket: "RGT-1", note: "linked, no commit" },
			{ ref: "Elsewhere.Script", kind: "Code / Object", ticket: "RGT-1", note: "linked, not in this folder" },
		]);
	});

	test("a name in a registry's row counts when it is a file: a table is not a script", () => {
		const found = releaseContents([ticket("RGT-1", [], { names: ["RGT_LOTS", "Reagents.ExpiringLots"] })], ["src/Reagents/ExpiringLots.ds"], FOLDERS);
		expect(found.scripts.map((s) => s.ref)).toEqual(["src/Reagents/ExpiringLots.ds"]);
	});

	test("a script that was renamed or taken out has to go where it was, unless the release itself brought it", () => {
		const found = releaseContents(
			[
				ticket("RGT-1", [
					commit("A in/New.ssl", "M src/Old.ssl"),
					commit("R in/New.ssl > src/New.ssl", "R src/Old.ssl > src/Newer.ssl", "D src/Gone.ssl", "A src/Short.ssl"),
					commit("D src/Short.ssl"),
				]),
			],
			["src/New.ssl", "src/Newer.ssl"],
			FOLDERS,
		);
		expect(found.scripts.map((s) => [s.kind, s.ref])).toEqual([
			["SSL Script", "src/New.ssl"],
			["SSL Script", "src/Newer.ssl"],
			["Removed", "src/Old.ssl"],
			["Removed", "src/Gone.ssl"],
		]);
		const runbook = assembleDeploymentRunbook({ scripts: found.scripts });
		expect(runbook).toContain("- [ ] Import SSL Script `src/New.ssl` (RGT-1).");
		expect(runbook).toContain("- [ ] Take out `src/Old.ssl` (RGT-1).");
	});

	test("a ticket of which nothing is in the release is named, with what is known of it: nothing, only documents, or changes of which nothing is left", () => {
		const tickets = [ticket("RGT-1", [commit("M docs/a.md")]), ticket("RGT-2", []), ticket("RGT-3", [commit("A src/Try.ssl"), commit("D src/Try.ssl")]), ticket("RGT-4", [commit("M src/A.ssl")])];
		const found = releaseContents(tickets, ["src/A.ssl"], FOLDERS);
		expect([found.unknown, found.documentsOnly, found.undone, found.gone]).toEqual([["RGT-2"], ["RGT-1"], ["RGT-3"], []]);
		expect(found.scripts.map((s) => s.ref)).toEqual(["src/A.ssl"]);
	});

	test("a script that a commit without a ticket renamed later is in the list by its name of now; one that was removed is named as gone", () => {
		const tickets = [ticket("RGT-1", [commit("M src/Old.ssl", "M src/Dropped.ssl", "M docs/gone.md")]), ticket("RGT-2", [commit("M src/Old.ssl")])];
		const moves = [commit("R src/Old.ssl > src/Between.ssl"), commit("R src/Between.ssl > src/New.ssl", "D src/Dropped.ssl")].reverse();
		const without = releaseContents(tickets, ["src/New.ssl"], FOLDERS);
		expect(without.scripts).toEqual([]);
		expect(without.gone).toEqual([{ path: "src/Old.ssl", ticket: "RGT-1, RGT-2" }, { path: "src/Dropped.ssl", ticket: "RGT-1" }]);
		const found = releaseContents(tickets, ["src/New.ssl"], FOLDERS, moves);
		expect(found.scripts).toEqual([{ ref: "src/New.ssl", kind: "SSL Script", ticket: "RGT-1, RGT-2", note: "was src/Old.ssl" }]);
		expect(found.gone).toEqual([{ path: "src/Dropped.ssl", ticket: "RGT-1" }]);
		expect(found.unknown).toEqual([]);
	});

	test("a merge says again what its own commits brought, and nothing is in the list twice or taken out that never was there", () => {
		const branch = [commit("A src/New.ssl", "A src/Try.ssl"), commit("M src/New.ssl", "D src/Try.ssl", "R src/Was.ssl > src/Is.ssl")];
		const found = releaseContents(
			[ticket("RGT-1", [...branch, commit("A src/New.ssl", "D src/Try.ssl", "R src/Was.ssl > src/Is.ssl", "M src/Conflict.ssl")])],
			["src/New.ssl", "src/Is.ssl", "src/Conflict.ssl"],
			FOLDERS,
		);
		expect(found.scripts.map((s) => `${s.kind} ${s.ref}`)).toEqual(["SSL Script src/New.ssl", "SSL Script src/Is.ssl", "SSL Script src/Conflict.ssl", "Removed src/Was.ssl"]);
	});

	test("a link to what the release itself took out or renamed is nothing to import, and says where it is now", () => {
		const commits = [commit("D src/Gone.ssl", "R src/Old.ssl > src/New.ssl", "M src/Later.ssl")];
		const links = ["src/Gone.ssl", "src/Old.ssl", "src/Later.ssl", "src/Before.ssl"];
		const moves = [commit("R src/Later.ssl > src/Now.ssl", "R src/Before.ssl > src/After.ssl")];
		const found = releaseContents([ticket("RGT-1", commits), ticket("RGT-2", [], { links })], ["src/New.ssl", "src/Now.ssl", "src/After.ssl"], FOLDERS, moves);
		expect(found.scripts.map((s) => `${s.kind} ${s.ref} (${s.ticket}${s.note ? `; ${s.note}` : ""})`).sort()).toEqual([
			"Removed src/Gone.ssl (RGT-1)",
			"Removed src/Old.ssl (RGT-1)",
			"SSL Script src/After.ssl (RGT-2; linked, no commit)",
			"SSL Script src/New.ssl (RGT-1, RGT-2)",
			"SSL Script src/Now.ssl (RGT-1, RGT-2; was src/Later.ssl)",
		]);
	});

	test("a changed file of a kind without a list is named, and is not called a document", () => {
		const found = releaseContents([ticket("RGT-1", [commit("M web.config", "M in/Rules.ssl.txt", "M in/pkg.pls", "M .gitignore", "M docs/a.png")]), ticket("RGT-2", [commit("M .gitignore", "M README.md")]), ticket("RGT-3", [commit("M web.config")])], ["web.config", "in/Rules.ssl.txt", "in/pkg.pls", ".gitignore", "docs/a.png", "README.md"], FOLDERS);
		expect(found.scripts.map((s) => s.ref)).toEqual(["in/Rules.ssl.txt"]);
		expect(found.sql).toEqual([{ path: "in/pkg.pls", ticket: "RGT-1" }]);
		expect(found.other).toEqual([{ path: "web.config", ticket: "RGT-1, RGT-3" }]);
		expect(found.documentsOnly).toEqual(["RGT-2"]);
		expect([found.undone, found.unknown]).toEqual([[], []]);
	});

	test("SQL and tests that are only linked say so too, and a further folder of the workspace has its tests and documents", () => {
		const found = releaseContents(
			[ticket("RGT-1", [commit("M Shared/tests/T.ssl", "M Shared/docs/x.ssl", "M Shared/src/S.ssl")], { links: ["schema/a.sql"], tests: ["tests/Linked.ssl"] })],
			["Shared/tests/T.ssl", "Shared/docs/x.ssl", "Shared/src/S.ssl", "schema/a.sql", "tests/Linked.ssl"], FOLDERS, [], ["Shared"],
		);
		expect(found.scripts.map((s) => s.ref)).toEqual(["Shared/src/S.ssl"]);
		expect(found.tests).toEqual([{ ref: "Shared/tests/T.ssl", ticket: "RGT-1" }, { ref: "tests/Linked.ssl", ticket: "RGT-1", note: "linked, no commit" }]);
		expect(found.sql).toEqual([{ path: "schema/a.sql", ticket: "RGT-1", note: "linked, no commit" }]);
	});

	test("SQL that changes the system is seen behind a guard, in a block, or without a semicolon", () => {
		for (const sql of [
			"IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'A') CREATE TABLE A (B INT)",
			"BEGIN EXECUTE IMMEDIATE 'CREATE TABLE A (B INT)'; END;", "EXEC sp_rename 'A.B', 'C', 'COLUMN'", "TRUNCATE TABLE A", "COMMENT ON TABLE A IS 'lots'",
			"UPDATE A SET B = 1", "DELETE FROM A", "SELECT B INTO C FROM A", "GRANT SELECT ON A TO B",
		])
			expect([sql, changesDatabase(sql)]).toEqual([sql, true]);
		for (const sql of ["DELETE FROM A;\nINSERT INTO A VALUES (1);", "INSERT INTO A SELECT B FROM C", "SELECT [create], \"drop\" FROM A /* alter */", "INSERT INTO A VALUES ('-- it''s'); -- update"])
			expect([sql, changesDatabase(sql)]).toEqual([sql, false]);
	});

	test("SQL that makes or changes a table is run at the system; rows for the tests are not", () => {
		expect(changesDatabase("-- create it\nCREATE TABLE A (B INT);")).toBe(true);
		expect(changesDatabase("insert into A values ('x');\nALTER TABLE A ADD C INT")).toBe(true);
		expect(changesDatabase("-- CREATE TABLE A\nINSERT INTO A VALUES ('drop table B');")).toBe(false);
		const runbook = assembleDeploymentRunbook({
			sqlArtifacts: [
				{ path: "schema/tables.sql", kind: "DDL", source: "", ticket: "RGT-1" },
				{ path: "schema/seed.sql", kind: "SQL data", source: "RGT-1" },
				{ path: "schema/tables.md", kind: "Schema doc", source: "RGT-1" },
			],
			sqlTables: [
				{ name: "LOTS", path: "schema/tables.sql", dependsOn: ["REAGENTS"] },
				{ name: "REAGENTS", path: "schema/tables.sql" },
				{ name: "AUDIT", path: "schema/audit.sql", dependsOn: ["LOTS"] },
			],
		});
		expect(runbook.match(/^- \[ \] Apply .*$/gm)).toEqual([
			"- [ ] Apply table DDL `REAGENTS`, `LOTS` (`schema/tables.sql`).",
			"- [ ] Apply table DDL `AUDIT` (`schema/audit.sql`).",
		]);
		// Left out of the steps, and still named: "none known" beside it would say that it is not needed.
		expect(runbook).toContain("SQL that only adds or reads rows, not part of the changes above. Run it only where the target needs it: `schema/seed.sql`.");
	});
});

describe("what a ticket still needs before it is turned over", () => {
	const files: DocFile[] = [
		{ path: "/ws/docs/tickets/RGT-1.md", name: "RGT-1.md", group: "tickets", exists: true, ticket: "RGT-1", title: "Check lots", status: "done", tasks: { done: 2, total: 2 } },
		{ path: "/ws/docs/registries/database.csv", name: "database.csv", group: "registries", exists: true, tickets: ["RGT-1"], forTickets: [{ key: "RGT-1", rows: 4, done: 0 }] },
	];

	test("a finished ticket is ready with its rows filled in: that they are verified at the site comes after", () => {
		const report = evaluateTicketReadiness(files, "RGT-1", { root: "/ws" })!;
		expect(report.ready).toBe(true);
		expect(report.pass).toBe(report.total);
		expect(report.after).toEqual([{ label: "Database objects", detail: "4 rows to mark verified or migrated", path: files[1]!.path }]);
		const runbook = assembleDeploymentRunbook({
			registries: [{ title: "Database objects", headers: ["object", "ticket", "status"], rows: [["LOTS", "RGT-1", "found"], ["RUNS", "RGT-1", "verified"], ["OLD", "RGT-1", "dropped"]] }],
		});
		expect(runbook).toContain("- [ ] Database objects: mark the row of these tickets `verified` or `migrated`.");
	});

	test("a ticket of which nobody can say what it changed is not called ready for promotion, and is not held back", () => {
		const none = { unknown: [], documentsOnly: [], undone: [] };
		const of = (changes: Record<string, string[]>) => evaluateTicketReadiness(files, "RGT-1", { root: "/ws", changes: { ...none, ...changes } })!;
		const manifest = (changes: Record<string, string[]>) =>
			assembleDeploymentManifestMarkdown({ projectName: "P", generatedOn: "", ticketKey: "RGT-1", ticketTitle: "", scopeTickets: [], scripts: [], registries: [], sqlArtifacts: [], readiness: of(changes) });
		const unknown = of({ unknown: ["RGT-1"] });
		expect([unknown.ready, readyWord(unknown)]).toEqual([true, "NOTHING OPEN"]);
		expect(unknown.checks.at(-1)).toMatchObject({ level: "note", detail: "Not known from the commits or the links: RGT-1" });
		expect(manifest({ unknown: ["RGT-1"] })).toContain("Status: **Nothing open, but what was changed is not known**");
		expect(manifest({ unknown: ["RGT-1"] })).not.toContain("Ready for promotion");
		expect(readyWord(of({}))).toBe("READY");
		expect(manifest({ documentsOnly: ["RGT-1"] })).toContain("Status: **Ready for promotion**");
		expect(of({ documentsOnly: ["RGT-1"] }).checks.at(-1)).toMatchObject({ level: "pass", detail: "Only documents" });
	});

	test("Health does not say of a finished ticket that its rows are not verified", () => {
		expect(docChecks(files).filter((check) => /row/i.test(check.text))).toEqual([]);
	});
});

describe("[REQ-21] what a release calls and does not hold", () => {
	const script = (ref: string, kind = "SSL Script") => ({ ref, kind, ticket: "RGT-1" });
	const call = (from: string, to: string | null, name = to ?? "") => ({ from, to, name });

	test("a script that is called and not in the release is named once, with who calls it; what is in it is not", () => {
		const held = [script("src/A.ssl"), script("src/B.ssl")];
		const found = calledOutside(held, [
			call("src/B.ssl", "src/Shared.ssl"),
			call("src/A.ssl", "SRC/shared.ssl"),
			call("src/A.ssl", "src/Shared.ssl"),
			call("src/A.ssl", "src/b.ssl"),
			call("src/Other.ssl", "src/Far.ssl"),
			call("src/A.ssl", null, "Reagents.Gone"),
		], ["src/A.ssl", "src/B.ssl", "src/Shared.ssl", "src/Other.ssl", "src/Far.ssl"], "src");
		expect(found).toEqual({
			unchanged: [{ name: "src/Shared.ssl", by: ["src/A.ssl", "src/B.ssl"] }],
			missing: [{ name: "Reagents.Gone", by: ["src/A.ssl"] }],
		});
	});

	test("a script the release takes out does not count as held", () => {
		const removed = releaseContents([ticket("RGT-1", [commit("M src/A.ssl", "D src/Old.ssl")])], ["src/A.ssl"], FOLDERS).scripts;
		expect(removed.map((one) => one.ref)).toContain("src/Old.ssl");
		expect(calledOutside(removed, [call("src/A.ssl", null, "Old")], ["src/A.ssl"], "src").missing).toEqual([{ name: "Old", by: ["src/A.ssl"] }]);
		expect(calledOutside(removed, [call("src/Old.ssl", "src/Far.ssl")], ["src/A.ssl"], "src").unchanged).toEqual([]);
	});

	test("a call to a script that is gone from a category that is here leads nowhere; of a category of which nothing is here nothing is said", () => {
		const files = ["src/Invoices/Ledger.ssl", "src/Invoices/Open.ds", "src/Orders/Desk.ssl", "docs/Reports/Notes.md"];
		const lost = callsToNothing(
			[
				{ ...call("src/Orders/Desk.ssl", null, "Invoices.PriceCalc.PriceOf"), at: { path: "/ws/src/Orders/Desk.ssl", line: 12 } },
				call("src/Invoices/Ledger.ssl", null, "invoices.pricecalc.NoPrice"),
				call("src/Orders/Desk.ssl", null, "Invoices.Ledger.Gone"),
				call("src/Orders/Desk.ssl", null, "System.Mail.Send"),
				call("src/Orders/Desk.ssl", null, "Reports.Fax"),
				call("src/Orders/Desk.ssl", null, "Plain"),
				call("src/Orders/Desk.ssl", "src/Invoices/Ledger.ssl", "Invoices.Ledger"),
				// The server led these two to a procedure of that name: in a script that has another name now, and in one whose folder has.
				call("src/Orders/Late.ssl", "src/Invoices/Ledger.ssl", "Invoices.PriceCalc.Total"),
				call("src/Orders/Late.ssl", "src/Desk/Slips.ssl", "Orders.Slips.Print"),
			],
			files,
			"src",
		);
		expect(lost).toEqual([
			{ name: "Invoices.Ledger.Gone", by: ["src/Orders/Desk.ssl"] },
			{ name: "Invoices.PriceCalc", by: ["src/Orders/Desk.ssl", "src/Invoices/Ledger.ssl", "src/Orders/Late.ssl"], at: { path: "/ws/src/Orders/Desk.ssl", line: 12 } },
		]);
	});

	test("a call by the name that a category had before leads nowhere, though the server finds the script, and is told what it is called now", () => {
		const files = ["src/Gauges/GaugeLib.ssl", "src/Gauges/GaugeGroup.ssl", "src/Common/Utils.ssl", "src/Desk/Slips.ssl", "src/Lots/Due.ssl"];
		const right = [call("src/Lots/Due.ssl", "src/Gauges/GaugeLib.ssl", "Gauges.GaugeLib.NameOf"), call("src/Lots/Due.ssl", "src/Common/Utils.ssl", "Common.Utils.Trim")];
		const lost = (...calls: ReturnType<typeof call>[]) => callsToNothing([...right, ...calls], files, "src").map(({ name, now }) => `${name} > ${now ?? ""}`);
		// By the name of its procedure the server finds the script in its new folder; one that is called as a whole it does not.
		expect(lost(call("src/Lots/Due.ssl", "src/Gauges/GaugeLib.ssl", "Meters.GaugeLib.NameOf"))).toEqual(["Meters.GaugeLib > Gauges.GaugeLib"]);
		expect(lost(call("src/Lots/Due.ssl", null, "Meters.GaugeGroup"), call("src/Lots/Due.ssl", null, "meters.gaugelib.Gone"))).toEqual(["Meters.GaugeGroup > Gauges.GaugeGroup", "meters.gaugelib > Gauges.GaugeLib"]);
		// A script that moved to another category, while others stayed.
		expect(lost(call("src/Lots/Due.ssl", "src/Gauges/GaugeLib.ssl", "Common.GaugeLib.NameOf"))).toEqual(["Common.GaugeLib > Gauges.GaugeLib"]);
		// What the system brings along is not ours, though one of its scripts is named as one of ours.
		expect(lost(call("src/Lots/Due.ssl", null, "System.Utils.Now"), call("src/Lots/Due.ssl", null, "System.Mail.Send"))).toEqual([]);
		// Nor is it where the one of ours covers that one: the advice would have it call itself.
		const cover = [call("src/Lots/Due.ssl", "src/Common/Utils.ssl", "Common.Utils.Now"), call("src/Common/Utils.ssl", null, "Vendor_Time.Utils.Now")];
		expect(lost(...cover, call("src/Lots/Due.ssl", null, "Vendor_Time.Utils.Now"))).toEqual([]);
		// A script that still calls itself by the old name is no cover, where others that are called there have none.
		const itself = [call("src/Gauges/GaugeLib.ssl", "src/Gauges/GaugeLib.ssl", "Meters.GaugeLib.NameOf"), call("src/Gauges/GaugeLib.ssl", null, "Meters.GaugeLib.Gone")];
		for (const own of itself) expect(lost(own, call("src/Lots/Due.ssl", null, "Meters.GaugeLib"), call("src/Lots/Due.ssl", null, "Meters.GaugeGroup"))).toEqual(["Meters.GaugeGroup > Gauges.GaugeGroup", "Meters.GaugeLib > Gauges.GaugeLib"]);
		// The cover is not told to call itself either where the server takes it for the script it covers.
		expect(lost(call("src/Lots/Due.ssl", "src/Common/Utils.ssl", "Common.Utils.Now"), call("src/Common/Utils.ssl", "src/Common/Utils.ssl", "Vendor_Time.Utils.Now"))).toEqual([]);
		// A folder that nobody calls by its name is named as the project likes.
		expect(lost(call("src/Lots/Due.ssl", "src/Desk/Slips.ssl", "Orders.Slips.Print"))).toEqual([]);
	});
});
