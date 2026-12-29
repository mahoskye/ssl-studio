// What a whole working day on a project of statements and invoices turned up (2026-12-25): one test for each thing that
// was in the way, on text and tickets written for it.
import { readinessSaid, ticketsCell } from "../src/shared/docExport";
import { orphanDocChecks } from "../src/shared/docChecks";
import { summaryOf } from "../src/shared/frontMatter";
import { typeAhead, typedWord } from "../src/view/panels/rowMoves";
import { beginsScriptName, referencedSchemaTables, referencedTableNames } from "../src/shared/schemaIndex";
import { describe, expect, test } from "bun:test";
import { SearchQuery } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { createEffect, createRoot, createSignal, flush, mapArray } from "solid-js";
import { continuesItem } from "../src/shared/listIndent";
import { decisionFile, decisionLike, formOfTickets, homeOfDecisions, homeOfRegistries, rowTally, statusChoices, statusSaid } from "../src/shared/projectDocs";
import { ticketsOfBranch } from "../src/shared/menuBar";
import type { DocFile } from "../src/shared/protocol";
import { parseCreateTables, sqlTablesToMarkdown } from "../src/shared/sqlSchema";
import { extractTags } from "../src/shared/tags";
import { importLeftOver, isTicketExport, ticketsFromTable } from "../src/shared/ticketImport";
import { parseCsv } from "../src/shared/csv";
import { commonestTickets, docsGoverningFile, docsToLookAt, ticketsForFile, ticketsNotOver, ticketsToOffer, workLinkOf } from "../src/shared/workContext";
import { computeMinimalTextChange, cursorAfter, cursorsAfter, placeAfter, textChanges, whereChanged } from "../src/shared/textChanges";
import { workList } from "../src/shared/workList";
import { questionParts } from "../src/view/agent/feed";
import { listener } from "../src/view/agent/listener";
import { chosenInBox, chosenInCell } from "../src/shared/markdownTables";
import { matchCount } from "../src/view/editor/cmFindPanel";
import { changeSize, changeStops, CSV_DRAWN, firstChangeIn, levelHeights, partWith, rowsDrawn } from "../src/view/editor/reviewFlow";
import { clipFollows, clipItems, countSaid, outermost, pastedFromOutside } from "../src/view/panels/explorerMoves";
import { questionAndRest } from "../src/shared/contextMenu";
import { rowPick } from "../src/view/panels/rowPick";

const ticket = (key: string, more: Partial<DocFile> = {}): DocFile => ({ path: `/ws/docs/tickets/${key}/${key}.md`, name: `${key}.md`, group: "tickets", exists: true, ticket: key, title: key, ...more });

describe("a ticket's status", () => {
	const jira = ["To Do", "To Do", "In Progress", "To Do"];
	test("is chosen from the project's own words, and ours are written as it writes its own", () => {
		expect(statusChoices({ group: "tickets" }, jira)).toEqual(["To Do", "In Progress", "Done", "Blocked", "Dropped"]);
		expect(statusChoices({ group: "tickets" })).toEqual(["open", "in progress", "done", "blocked", "dropped"]);
	});
	test("a word that is none of ours is offered after those of its step", () => {
		const choices = statusChoices({ group: "tickets" }, ["In Review", "In Progress", "To Do"]);
		expect(choices).toContain("In Review");
		expect(choices.indexOf("In Review")).toBeGreaterThan(choices.indexOf("To Do"));
		expect(choices.indexOf("In Review")).toBeLessThan(choices.indexOf("Done"));
	});
	test("a ticket in review does not take \"in progress\" off the list", () => {
		expect(statusChoices({ group: "tickets" }, ["open", "in review"])).toEqual(["open", "in progress", "in review", "done", "blocked", "dropped"]);
		expect(statusSaid({ group: "tickets" }, "in progress", ["Ready for test", "To Do"])).toBe("In progress");
	});
	test("what the application sets itself is said in the project's word", () => {
		expect(statusSaid({ group: "tickets" }, "done", ["To Do", "Closed"])).toBe("Closed");
		expect(statusSaid({ group: "tickets" }, "done", jira)).toBe("Done");
		expect(statusSaid({ group: "tickets" }, "done", [])).toBe("done");
	});
});

describe("beside a change of a script", () => {
	test("its plan, its spec and its open ticket are named, and not what was written of it for its day", () => {
		const file = (group: DocFile["group"], name: string, more: Partial<DocFile> = {}): DocFile => ({ path: `/ws/${name}`, name, group, exists: true, ...more });
		const files = [
			file("plans", "Desk.plan.json", { codeRefs: ["src/Desk.ssl"], tickets: ["PLR-1"] }),
			file("plans", "Desk.plan.md"),
			file("specs", "Desk.md", { codeRefs: ["src/Desk.ssl"], tickets: ["PLR-2"] }),
			file("specs", "lots-desk.md", { namesScripts: ["Desk"] }),
			file("specs", "Labels.md", { title: "Labels", namesScripts: ["Desk"] }),
			file("specs", "Desktop.md", { title: "The deskbound", namesScripts: ["Desk"] }),
			file("specs", "Old.md", { codeRefs: ["src/Desk.ssl"], status: "superseded" }),
			file("knowledge", "0004-sent-is-sent.md", { kind: "decisions", namesScripts: ["Desk"] }),
			file("docs", "reviews/PLR-712.md", { codeRefs: ["src/Desk.ssl"] }),
			file("registries", "scripts.csv", { codeRefs: ["src/Desk.ssl"] }),
			ticket("PLR-1", { status: "in progress" }),
			ticket("PLR-2", { status: "done" }),
		];
		expect(docsToLookAt(files, "/ws/src/Desk.ssl", "/ws").map((each) => each.file.name)).toEqual(["Desk.plan.json", "Desk.plan.md", "Desk.md", "lots-desk.md", "PLR-1.md"]);
		// Whoever asks for the script's papers gets them all.
		expect(docsGoverningFile(files, "/ws/src/Desk.ssl", "/ws")).toHaveLength(12);
		// However its words are written together or apart.
		const called = (name: string, title?: string) => docsToLookAt([file("specs", name, { ...(title ? { title } : {}), namesScripts: ["DueList"] })], "/ws/src/DueList.ssl", "/ws").length;
		expect([called("DueList.md"), called("due-list.md"), called("0007-due_list-again.md"), called("a.md", "The due list of lots"), called("duelist.md")]).toEqual([1, 1, 1, 1, 1]);
		expect([called("OverdueList.md"), called("DueListing.md"), called("list-due.md")]).toEqual([0, 0, 0]);
	});
});

describe("the ticket at hand", () => {
	const epic = ticket("BIL-40", { status: "In Progress" });
	const story = ticket("BIL-41", { status: "To Do", parent: "BIL-40", namesScripts: ["Billing.CustomerImport", "Billing.CustomerLib.PadCustNo"] });
	const files = [epic, story];
	test("is the one that names the script as STARLIMS does, in plain words", () => {
		expect(ticketsForFile(files, "/ws/src/Billing/CustomerImport.ssl", "/ws")).toEqual(["BIL-41"]);
		expect(ticketsForFile(files, "/ws/src/Billing/PriceLib.ssl", "/ws")).toEqual([]);
	});
	test("comes before the epic it belongs to, when both name the script", () => {
		expect(ticketsForFile([{ ...epic, namesScripts: ["Billing.CustomerImport"] }, story], "/ws/src/Billing/CustomerImport.ssl", "/ws")).toEqual(["BIL-41", "BIL-40"]);
	});
	test("is the script's for its tests too", () => {
		expect(ticketsForFile(files, "/ws/tests/CustomerImportTests.ssl", "/ws")).toEqual(["BIL-41"]);
		expect(ticketsForFile(files, "/ws/tests/OtherTests.ssl", "/ws")).toEqual([]);
	});
});

describe("the tables of a DBA's script", () => {
	const sql = `/* ===== ORDERS ===== */
-- One row for each order.
-- The office writes them.
CREATE TABLE ORDERS (
	ORDER_NO VARCHAR(12) NOT NULL PRIMARY KEY,
	STATUS CHAR(1) NOT NULL, -- O open, D done
	NOTE VARCHAR(80), CREATED_AT DATETIME -- when it came in
);

-- DROP TABLE OLD_ORDERS;
CREATE TABLE ORDER_LINES (ORDER_NO VARCHAR(12) NOT NULL);`;
	const [orders, lines] = parseCreateTables(sql);
	test("keep what its comments say of a table and a column", () => {
		expect(orders!.comment).toBe("One row for each order. The office writes them.");
		expect(orders!.columns.find((c) => c.name === "STATUS")!.comment).toBe("O open, D done");
		const doc = sqlTablesToMarkdown([orders!]);
		expect(doc).toContain("One row for each order. The office writes them.");
		expect(doc).toContain("O open, D done");
	});
	test("say once where they come from, above the first table", () => {
		const doc = sqlTablesToMarkdown([orders!, lines!], "_inbox/tables.sql");
		expect(doc.match(/Generated from/g)).toHaveLength(1);
		expect(doc.indexOf("Generated from")).toBeLessThan(doc.indexOf("## "));
	});
	test("a heading of some words between rules is one all the same", () => {
		expect(parseCreateTables("-- ***** Who may see what *****\nCREATE TABLE RIGHTS (A INT);")[0]!.comment).toBe("Who may see what");
	});
	test("take no statement put out of use for a description, nor a comment that may be of either of two columns", () => {
		expect(lines!.comment).toBeUndefined();
		expect(orders!.columns.find((c) => c.name === "NOTE")!.comment).toBeUndefined();
	});
});

describe("a list item written over several lines", () => {
	const above = (lines: string[]) => (up: number) => lines[lines.length - up];
	test("goes on under its own text", () => {
		expect(continuesItem("  on the next line", above(["- An item that goes"]))).not.toBeNull();
	});
	test("a new item, text at the margin and code after an empty line do not", () => {
		expect(continuesItem("  - another", above(["- An item"]))).toBeNull();
		expect(continuesItem("at the margin", above(["- An item"]))).toBeNull();
		expect(continuesItem("      code", above(["- An item", ""]))).toBeNull();
	});
});

describe("an agent that is done and goes on asking", () => {
	const read = { name: "read", args: { path: "src/a.ssl" } } as const;
	const edit = { name: "edit", args: { path: "src/a.ssl" } } as const;
	const other = (i: number) => ({ name: "read", args: { path: `src/${i}.ssl` } }) as const;
	const answer = { text: "1 :PROCEDURE A;" };
	/** A turn as the editor runs it: a call is refused, or carried out and heard. */
	const turn = () => {
		const ended: string[] = [];
		const { refusal, hear } = listener((why) => ended.push(why));
		return { ended, call: (call: Parameters<typeof hear>[0], told: Parameters<typeof hear>[1]) => refusal(call) ?? hear(call, told) };
	};

	test("is told that it asked before, then gets no answer any more, then has to answer itself", () => {
		const { ended, call } = turn();
		call(edit, { text: "Changed." });
		expect(call(read, answer)).toEqual(answer);
		expect(call(read, answer).text).toStartWith(`${answer.text}\n\n(You asked this before`);
		const third = call(read, answer).text;
		expect(third).toStartWith("You have asked this three times");
		expect(third).not.toContain(answer.text);
		expect(call(read, answer).text).toContain("Answer the user now");
		// It is not carried out any more either, whatever is asked.
		expect(call(other(1), { text: "news" }).text).toContain("Answer the user now");
		expect(call(other(2), { text: "news" }).text).toContain("Answer the user now");
		expect(ended).toEqual([]);
		call(other(3), { text: "news" });
		expect(ended).toHaveLength(1);
	});
	test("asks for a change once more that only came at a wrong moment, and is not told to say that it is done", () => {
		const { ended, call } = turn();
		const wait = { text: "NOT CHANGED: the person is typing in it.", failed: true, later: true };
		for (let i = 0; i < 9; i++) expect(call(edit, wait)).toEqual(wait);
		expect(ended).toEqual([]);
	});

	test("a change starts the count anew, and another answer is news", () => {
		const { ended, call } = turn();
		for (let i = 0; i < 40; i++) {
			call(read, answer);
			call(edit, { text: "Done." });
			expect(call(read, { text: `${i}` }).text).toBe(`${i}`);
		}
		expect(ended).toEqual([]);
	});
	test("a change is made even when nothing is looked up any more, and it goes on from there", () => {
		const { ended, call } = turn();
		for (let i = 0; i < 5; i++) call(read, answer);
		expect(call(other(1), { text: "news" }).failed).toBe(true);
		expect(call(edit, { text: "Changed." })).toEqual({ text: "Changed." });
		expect(call(other(1), { text: "news" })).toEqual({ text: "news" });
		expect(ended).toEqual([]);
	});
	test("one that has changed nothing yet may look at 136 things and come back to a few", () => {
		const { ended, call } = turn();
		for (let i = 0; i < 136; i++) expect(call(other(i), { text: `${i}` }).failed).toBeUndefined();
		for (let i = 0; i < 7; i++) expect(call(other(i), { text: `${i}` }).failed).toBeUndefined();
		expect(ended).toEqual([]);
	});
	test("one that looks and looks and never begins is told so, with the answer, and again after as many more", () => {
		const { ended, call } = turn();
		const told = Array.from({ length: 81 }, (_, i) => call(other(i), { text: `${i}` }).text);
		expect(told[38]).toBe("38");
		expect(told[39]).toStartWith("39\n\n(You have looked up 40 things in this turn and changed nothing.");
		expect(told[40]).toBe("40");
		expect(told[79]).toStartWith("79\n\n(You have looked up 80 things");
		expect(told.filter((text) => text.includes("changed nothing"))).toHaveLength(2);
		expect(ended).toEqual([]);
		// Where the fortieth is one that it asked before, the next new one says it.
		const again = turn();
		const heard = Array.from({ length: 42 }, (_, i) => again.call(other(i === 39 ? 0 : i), { text: `${i === 39 ? 0 : i}` }).text);
		expect(heard.flatMap((text, i) => (text.includes("changed nothing") ? [i] : []))).toEqual([40]);
		// Not so once it has begun.
		const begun = turn();
		begun.call(edit, { text: "Changed." });
		for (let i = 0; i < 45; i++) expect(begun.call(other(i), { text: `${i}` }).text).toBe(`${i}`);
	});
	test("one that is done and looks at one new thing after another is asked to answer too", () => {
		const { call } = turn();
		call(edit, { text: "Changed." });
		const told = Array.from({ length: 80 }, (_, i) => call(other(i), { text: `${i}` }));
		expect(told[78]!.failed).toBeUndefined();
		expect(told[79]!.text).toContain("Answer the user now");
	});
});

test("a question is shown as it was typed, and what went with it apart", () => {
	expect(questionParts("Write it (all of it).  (with BIL-41, 1 table)  (no code goes with this question)")).toEqual({ asked: "Write it (all of it).", withIt: "With BIL-41, 1 table; no code goes with this question" });
	expect(questionParts("Why (here)?")).toEqual({ asked: "Why (here)?", withIt: "" });
	// What goes along with a second question says of itself that it has changed since, in brackets of its own.
	expect(questionParts("And the wells?  (with diagnostics (1); GN-106, 1 plan, 3 related tickets (updated); 12 script names (updated))  (no code goes with this question)")).toEqual({
		asked: "And the wells?",
		withIt: "With diagnostics (1); GN-106, 1 plan, 3 related tickets (updated); 12 script names (updated); no code goes with this question",
	});
});

test("a file that is new takes no line away", () => {
	const all = { originalStartLineNumber: 1, originalEndLineNumber: 1, modifiedStartLineNumber: 1, modifiedEndLineNumber: 286 };
	expect(changeSize([all], { before: 0, after: 286 })).toBe("286 lines added or changed");
	expect(changeSize([all])).toBe("286 lines added or changed, 1 line removed or changed");
	// The empty line behind the last line end is none of its lines; a line end that came or went there is said as that.
	expect(changeSize([all], { before: 0, after: 285 })).toBe("285 lines added or changed");
	expect(changeSize([{ originalStartLineNumber: 3, originalEndLineNumber: 0, modifiedStartLineNumber: 4, modifiedEndLineNumber: 4 }], { before: 3, after: 3 })).toBe("Only the end of the last line differs");
});

test("the find bar says how many matches there are, and which one this is", () => {
	const doc = "the price of the day, The price";
	const at = (from: number, to: number) => EditorState.create({ doc, selection: { anchor: from, head: to } });
	expect(matchCount(at(13, 16), new SearchQuery({ search: "the" }))).toEqual({ at: 2, of: 3, more: false });
	expect(matchCount(at(0, 0), new SearchQuery({ search: "the", caseSensitive: true }))).toEqual({ at: 0, of: 2, more: false });
	expect(matchCount(at(0, 0), new SearchQuery({ search: "(", regexp: true })).of).toBe(0);
	expect(matchCount(EditorState.create({ doc: "a ".repeat(3000) }), new SearchQuery({ search: "a" }))).toEqual({ at: 0, of: 999, more: true });
});

describe("several rows chosen together", () => {
	const rows = ["a", "b", "c", "d"];
	const click = (keys: { ctrlKey?: boolean; shiftKey?: boolean } = {}) => ({ ctrlKey: false, metaKey: false, shiftKey: false, ...keys }) as MouseEvent;
	const picking = (run: (pick: ReturnType<typeof rowPick<string>>) => void) => {
		const { pick, dispose } = createRoot((dispose) => {
			const pick = rowPick<string>(() => rows);
			for (const key of rows) pick.drawn(() => key, () => key.toUpperCase());
			return { pick, dispose };
		});
		flush();
		run(pick);
		dispose();
	};
	test("Shift takes the rows between, Ctrl one more or one less, and a plain click none but its own", () =>
		picking((pick) => {
			expect(pick.click("b", click())).toBe(false);
			expect(pick.click("d", click({ shiftKey: true }))).toBe(true);
			flush();
			expect(pick.with("c", "C")).toEqual(["B", "C", "D"]);
			expect(pick.with("a", "A")).toEqual(["A"]);
			pick.click("c", click({ ctrlKey: true }));
			flush();
			expect(pick.with("b", "B")).toEqual(["B", "D"]);
			pick.click("a", click());
			flush();
			expect(pick.any()).toBe(false);
		}));
	test("the first row clicked is one of them when Ctrl chooses the second", () =>
		picking((pick) => {
			pick.click("a", click());
			pick.click("c", click({ ctrlKey: true }));
			flush();
			expect(pick.with("a", "A")).toEqual(["A", "C"]);
		}));
	test("Ctrl+A chooses every row, Ctrl+click leaves one out, Escape lets go", () =>
		picking((pick) => {
			const key = (name: string, ctrlKey = false) => ({ key: name, ctrlKey, metaKey: false, shiftKey: false, altKey: false }) as KeyboardEvent;
			expect(pick.key(key("Escape"))).toBe(false);
			expect(pick.key(key("a"))).toBe(false);
			expect(pick.key(key("a", true))).toBe(true);
			flush();
			expect(rows.every((row) => pick.has(row))).toBe(true);
			pick.click("b", { ctrlKey: true } as MouseEvent);
			flush();
			expect(rows.filter((row) => !pick.has(row))).toEqual(["b"]);
			expect(pick.key(key("Escape"))).toBe(true);
			flush();
			expect(pick.any()).toBe(false);
		}));
	test("Shift and the arrow keys take one row after the other, and an arrow alone lets them go", () =>
		picking((pick) => {
			pick.step("b", "c", true);
			flush();
			pick.step("c", "d", true);
			flush();
			expect(pick.with("b", "B")).toEqual(["B", "C", "D"]);
			pick.step("d", "c", false);
			flush();
			expect(pick.any()).toBe(false);
		}));
	test("a folder goes with what is in it, and is counted as what it is", () => {
		const chosen = [{ path: "/w/src", kind: "dir" }, { path: "/w/src/a.ssl", kind: "file" }, { path: "/w/b.ssl", kind: "file" }] as const;
		expect(outermost(chosen).map((one) => one.path)).toEqual(["/w/src", "/w/b.ssl"]);
		expect(countSaid(outermost(chosen))).toBe("2 files and folders");
	});
	test("what was cut together stays held when one of them is gone", () => {
		const held = { path: "/w/a", kind: "file" as const, cut: true, more: [{ path: "/w/b", kind: "file" as const }, { path: "/w/c", kind: "file" as const }] };
		expect(clipFollows(held, (path) => path)).toBe(held);
		expect(clipItems(clipFollows(held, (path) => (path === "/w/a" ? null : path))!).map((one) => one.path)).toEqual(["/w/b", "/w/c"]);
		expect(clipFollows(held, () => null)).toBeNull();
	});
	test("the same files in the system's clipboard are this app's own, and another number of them is not", () => {
		const held = { path: "/w/a", kind: "file" as const, cut: true, offered: ["/w/a", "/w/b"], more: [{ path: "/w/b", kind: "file" as const }] };
		const [a, b] = [{ path: "/w/a", kind: "file" as const }, { path: "/w/b", kind: "file" as const }];
		expect(pastedFromOutside(held, [a, b])).toBeNull();
		expect(pastedFromOutside(held, [a])).toEqual([a]);
	});
	test("a cut of several stays a cut when one of them was thrown away or renamed since", () => {
		const file = (path: string) => ({ path, kind: "file" as const });
		const held = { ...file("/w/a"), cut: true, offered: ["/w/a", "/w/b", "/w/c"], more: [file("/w/b"), file("/w/c")] };
		const gone = clipFollows(held, (path) => (path === "/w/a" ? null : path));
		expect(pastedFromOutside(gone, [file("/w/b"), file("/w/c")])).toBeNull();
		const renamed = clipFollows(held, (path) => (path === "/w/b" ? "/w/b2" : path));
		expect(pastedFromOutside(renamed, [file("/w/a"), file("/w/c")])).toBeNull();
		// Copied in the file manager since: fewer of them, or another.
		expect(pastedFromOutside(renamed, [file("/w/a")])).toHaveLength(1);
		expect(pastedFromOutside(gone, [file("/w/b"), file("/x/c")])).toHaveLength(2);
	});
	test("a list that is read again keeps what is chosen, and what is done with it has the rows as they are now", async () => {
		// As Source control's list, after anybody has written a file: every row is made anew, of a new thing with the same key.
		const read = (paths: readonly string[], round: number) => paths.map((path) => ({ path, round }));
		const { pick, setRows, dispose } = createRoot((dispose) => {
			const [shown, setRows] = createSignal(read(rows, 0));
			const pick = rowPick<{ path: string; round: number }>(() => shown().map((row) => row.path));
			createEffect(mapArray(shown, (row) => pick.drawn(() => row.path, () => row)), () => {});
			return { pick, setRows, dispose };
		});
		flush();
		pick.click("a", click());
		pick.click("c", click({ ctrlKey: true }));
		for (let round = 1; round < 4; round++) {
			flush();
			await Promise.resolve();
			setRows(read(round === 2 ? ["new", ...rows] : rows, round));
			flush();
			await Promise.resolve();
			flush();
			expect(pick.with("a", { path: "a", round })).toEqual([{ path: "a", round }, { path: "c", round }]);
		}
		// One that was put away is not chosen any more, and the other alone is no choice of several.
		setRows(read(["a", "b"], 4));
		flush();
		await Promise.resolve();
		flush();
		expect([pick.has("a"), pick.any()]).toEqual([false, true]);
		dispose();
	});
	test("a row that went and came back is not chosen any more, and after Escape Ctrl begins anew", async () => {
		const { pick, setRows, dispose } = createRoot((dispose) => {
			const [shown, setRows] = createSignal<readonly string[]>(rows);
			const pick = rowPick<string>(shown);
			const drawn = mapArray(shown, (key) => pick.drawn(() => key, () => key));
			createEffect(drawn, () => {});
			return { pick, setRows, dispose };
		});
		flush();
		pick.click("a", click());
		pick.click("c", click({ shiftKey: true }));
		flush();
		setRows(["c", "d"]);
		flush();
		await Promise.resolve();
		setRows(rows);
		flush();
		expect(pick.with("a", "a")).toEqual(["a"]);
		pick.click("a", click());
		pick.click("b", click({ ctrlKey: true }));
		flush();
		pick.key({ key: "Escape" } as KeyboardEvent);
		flush();
		pick.click("d", click({ ctrlKey: true }));
		flush();
		expect(rows.filter((row) => pick.has(row))).toEqual([]);
		expect(pick.with("d", "d")).toEqual(["d"]);
		dispose();
	});
});

describe("tickets from another system", () => {
	test("a word behind a # in their text is no tag here, and code is left as it is", () => {
		const { tickets } = ticketsFromTable(parseCsv('Issue key,Summary,Description\nBIL-1,The file,"The last line is #END and `#KEPT` stays.\n{code}\n#IN CODE\n{code}"\n'));
		expect(tickets[0]!.description).toContain("The last line is \\#END and `#KEPT` stays.");
		expect(tickets[0]!.description).toContain("\n#IN CODE\n");
		expect(extractTags(tickets[0]!.description)).toEqual([]);
	});
	test("code in a quote or by its indent, a link and an address keep their #", () => {
		const said = (text: string) => ticketsFromTable(parseCsv(`Key,Title,Description\nA-1,x,"${text.replaceAll('"', '""')}"\n`)).tickets[0]!.description;
		for (const text of ["> ```sql\n> SELECT * FROM #TMP\n> ```", "As it was:\n\n    SELECT * FROM #TMP\n    DROP TABLE #TMP", "See [the part](#part) and https://x.test/a#part", 'A <a href="#part">part</a> here', "- ```sql\n  SELECT * FROM #TMP\n  ```", "1. ```sql\n   SELECT 1\n   ```\n\nand then"])
			expect(said(text)).toBe(text);
		expect(said("- an item\n\n    with #END in it")).toBe("- an item\n\n    with \\#END in it");
	});
});

describe("the list of tickets", () => {
	const tickets = [ticket("BIL-1", { status: "In Progress" }), ticket("BIL-2", { status: "To Do" }), ticket("BIL-3", { status: "To Do" })];
	const keys = (files: DocFile[], options = {}) => workList(files, "/ws", options).rows.map((row) => row.file.ticket);
	test("a ticket that was marked done keeps its place while the list is held", () => {
		const done = tickets.map((one) => (one.ticket === "BIL-1" ? { ...one, status: "Done" } : one));
		expect(keys(done)).toEqual(["BIL-2", "BIL-3", "BIL-1"]);
		expect(keys(done, { statusFor: (one: DocFile) => tickets.find((was) => was.path === one.path)!.status })).toEqual(["BIL-1", "BIL-2", "BIL-3"]);
	});
});

describe("closing a ticket", () => {
	const check = (label: string, level: "pass" | "warn" | "note") => ({ label, level, ok: level === "pass", detail: "why" });
	test("it says all checks pass only when all of them do", () => {
		expect(readinessSaid([check("A", "pass")])).toBe("All release readiness checks pass.");
		expect(readinessSaid([check("A", "pass"), check("B", "note")])).toBe("Nothing stands in the way. Worth knowing: B (why).");
		expect(readinessSaid([check("A", "warn"), check("B", "note")])).toBe("Attention: A (why).");
	});
});

describe("the ticket offered for a commit", () => {
	const files = [["BIL-43", "BIL-45", "BIL-47"], ["BIL-47"], ["BIL-40"], ["BIL-47"], ["BIL-44"]];
	test("is first the one that most of the files are for", () => {
		expect(commonestTickets(files)[0]).toBe("BIL-47");
	});
	test("is the one in front only among those of as many files", () => {
		expect(commonestTickets(files, "bil-40").slice(0, 2)).toEqual(["BIL-47", "BIL-40"]);
		expect(commonestTickets([])).toEqual([]);
		// Offered are those that most files are for, not one that a shared document names besides.
		expect(ticketsToOffer([["BIL-47"], ["BIL-47"], ["BIL-47", "BIL-40", "BIL-41"]])).toEqual(["BIL-47"]);
		expect(ticketsToOffer([["BIL-47"], ["BIL-40"]])).toEqual(["BIL-47", "BIL-40"]);
		// Eight taken in at once: none by chance, only the one that is worked on.
		const eight = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`BIL-${n}`]);
		expect(ticketsToOffer(eight)).toEqual([]);
		expect(ticketsToOffer(eight, "bil-5")).toEqual(["BIL-5"]);
		expect(ticketsToOffer([])).toEqual([]);
	});
	test("A commit is offered the tickets that are still open, and a closed one only when it is about it", () => {
		const doc = (ticket: string, status: string) => ({ exists: true, group: "tickets", ticket, status, path: `/p/docs/tickets/${ticket}/${ticket}.md` }) as unknown as DocFile;
		const docs = [doc("BIL-7", "Done"), doc("BIL-40", "To Do"), doc("BIL-41", "In Progress"), doc("BIL-9", "Dropped")];
		const all = ["BIL-7", "BIL-9", "BIL-40", "BIL-41", "BIL-99"];
		// One there is no document of may be open: nothing says otherwise.
		expect(ticketsNotOver(all, docs, ["/p/src/Bill.ssl"])).toEqual(["BIL-40", "BIL-41", "BIL-99"]);
		// It is closed in this very commit, or was worked on until just now.
		expect(ticketsNotOver(all, docs, ["/p/docs/tickets/BIL-7/BIL-7.md"])).toEqual(["BIL-7", "BIL-40", "BIL-41", "BIL-99"]);
		expect(ticketsNotOver(["BIL-7"], docs, [], ["BIL-7 Rounded at last"])).toEqual(["BIL-7"]);
		expect(ticketsNotOver(["BIL-7"], docs, [], ["BIL-70 Another one"])).toEqual([]);
	});

	test("A branch says which ticket it is for, in the way this project names them", () => {
		expect(ticketsOfBranch("feature/BIL-47-round-up", ["BIL-1"])).toEqual(["BIL-47"]);
		expect(ticketsOfBranch("release/BIL-5.1", ["BIL-1"])).toEqual([]);
		expect(ticketsOfBranch("feature/utf-8-names", ["BIL-1"])).toEqual([]);
		expect(ticketsOfBranch("main", ["BIL-1"])).toEqual([]);
	});

});

describe("the cursor, when something else changes the document", () => {
	const before = "---\nstatus: Reopened\n---\n\n# Title\n";
	const change = computeMinimalTextChange(before, before.replace("Reopened", "Done"))!;
	test("stays with its text", () => {
		const after = before.replace("Reopened", "Done");
		expect(after.slice(placeAfter(before.indexOf("# Title"), [change]))).toBe("# Title\n");
		expect(placeAfter(2, [change])).toBe(2);
		expect(placeAfter(before.length, [change])).toBe(after.length);
	});
	test("is with its word when it is a cursor and others write the text on both sides of it again", () => {
		const after = (was: string, now: string) => {
			const [text, at] = [was.replace("|", ""), was.indexOf("|")];
			const place = cursorAfter(at, textChanges(text, now), text);
			return `${now.slice(0, place)}|${now.slice(place)}`;
		};
		expect([after("one redQ|", "one a dark redQ wine"), after("a re|d day", "one red evening")]).toEqual(["one a dark redQ| wine", "one re|d evening"]);
		// Of what differs the last letter may be the same, and the word be in the change with all the others.
		expect([after("end words here|\n", "end words and more here\nnew line\n"), after("so he|re\n", "so and there or here\nmore\n")]).toEqual(["end words and more here|\nnew line\n", "so and there or he|re\nmore\n"]);
		// Right before its word, which more stands before now, it stays with that.
		expect([after("|wine.\n", "good wine\n"), after("a|b ", "a ab")]).toEqual(["good |wine\n", "a a|b"]);
		// Its word is gone: it is where it was by number, and behind the word that is there. A shorter text it is behind.
		expect([after("body r|ed", "all that stood there"), after("say b|lack", "one two"), after("on the d|ay", "no")]).toEqual(["all that| stood there", "one two|", "no|"]);
		// Where the word is there no more, it keeps its place as far as the text goes.
		expect([after("a re|d day", "one blue evening"), after("before red|", "it"), after("red |", "blue red ")]).toEqual(["one |blue evening", "it|", "blue red |"]);
		// Nor is it in a word that only ends as the text did.
		expect([after("a dark red| wine", "blue"), after("wide re|d house", "wide"), after("a red wi|ne", "blue ine")]).toEqual(["blue|", "wide|", "blue ine|"]);
	});
	test("stays with its line when others put whole lines in above it, or take some away, also where the lines begin alike", () => {
		const after = (was: string, now: string) => {
			const [text, at] = [was.replace("|", ""), was.indexOf("|")];
			const place = cursorAfter(at, textChanges(text, now), text);
			return `${now.slice(0, place)}|${now.slice(place)}`;
		};
		expect(after("first\n|second line\n", "first\nput in between\nsecond line\n")).toBe("first\nput in between\n|second line\n");
		expect(after("- alpha\n|- beta\n", "- alpha\n- new\n- beta\n")).toBe("- alpha\n- new\n|- beta\n");
		expect(after("> one\n> |two\n", "> one\n> new\n> two\n")).toBe("> one\n> new\n> |two\n");
		expect(after("- on|e a\n", "- one b\n- one c\n- one a\n")).toBe("- one b\n- one c\n- on|e a\n");
		expect(after("- one b\n- one c\n- on|e a\n", "- one a\n")).toBe("- on|e a\n");
		// An item keeps its cursor with another number, and a line that was moved takes it along.
		expect(after("1. a\n|2. save\n3. b\n", "1. a\n2. look\n3. save\n4. b\n")).toBe("1. a\n2. look\n|3. save\n4. b\n");
		expect(after("> 9. |save\n> 10. b\n", "> 9. new\n> 10. save\n> 11. b\n")).toBe("> 9. new\n> 10. |save\n> 11. b\n");
		expect(after("- on|e\n- two\n- three\n", "- three\n- two\n- one\n")).toBe("- three\n- two\n- on|e\n");
		expect(after("1. one\n2. |two\n10. x\n", "9. x\n10. two\n11. one\n")).toBe("9. x\n10. |two\n11. one\n");
		// Of two that say the same it is not said which one is which.
		expect(after("same\nx\nsa|me\n", "same\nx\nnew\nsame\n")).toBe("same\nx\nnew\nsa|me\n");
		expect(textChanges("1. a\n2. save\n3. b\n", "1. a\n2. look\n3. save\n4. b\n")).toEqual([{ start: 5, endPrev: 5, insert: "2. look\n" }, { start: 5, endPrev: 6, insert: "3" }, { start: 13, endPrev: 14, insert: "4" }]);
		// The empty line at the end is written in: what an agent adds stands above it. In the middle of a line it is no line that comes in.
		expect([after("a\n|", "a\nb\n"), after("ab|cd\n", "abx\ncd\n")]).toEqual(["a\nb\n|", "ab|x\ncd\n"]);
		// What is chosen from the beginning of a line on stays that, and no more.
		const [text, now] = ["one\ntwo\nend\n", "one\nnew\ntwo\nend\n"];
		for (const [anchor, head] of [[4, 7], [7, 4]] as const) {
			const [range] = cursorsAfter([{ anchor, head }], textChanges(text, now), text);
			expect([range!.anchor, range!.head]).toEqual([anchor + 4, head + 4]);
		}
		// In the middle of a line what comes in right before it is not chosen either.
		expect(cursorsAfter([{ anchor: 4, head: 7 }], textChanges("say red", "say dark red"), "say red")).toEqual([{ anchor: 9, head: 12 }]);
		// Every place in every line, with one or two others that come in or go, or in another order. Items have the numbers they have then.
		const pool = ["one a", "one b", "- one c", "- one d", "- [ ] e f", "- [ ] g h", "> i j", "> k l", "> - m", "> - n", "# o p", "#. q", "#. r", "> #. u", "  s t"];
		const numbered = (lines: string[]) => lines.map((line, i) => line.replace("#.", `${i + 8}.`));
		let seed = 5;
		const random = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
		for (let i = 0; i < 4_000; i++) {
			const left = [...pool];
			const some = (n: number) => Array.from({ length: n }, () => left.splice(random(left.length), 1)[0]!);
			const [few, more] = [some(2 + random(4)), some(1 + random(2))];
			const where = random(few.length + 1);
			const many = [...few.slice(0, where), ...more, ...few.slice(where)];
			const left2 = [...few];
			const sorted = few.map(() => left2.splice(random(left2.length), 1)[0]!);
			for (const [was, now] of [[few, many], [many, few], [few, sorted]] as const) {
				const [had, has] = [numbered(was), numbered(now)];
				const [text, next] = [had, has].map((lines) => `${lines.join("\n")}\n`) as [string, string];
				const changes = textChanges(text, next);
				for (const each of few) {
					const [line, there] = [had[was.indexOf(each)]!, has[now.indexOf(each)]!];
					const number = each.indexOf("#.");
					for (let col = 0; col <= line.length; col++) {
						// Within a number of two figures there is no place that stays the same.
						if (number >= 0 && col > number && col < number + /\d+/.exec(line)![0].length) continue;
						const place = cursorAfter(text.indexOf(`${line}\n`) + col, changes, text);
						const should = next.indexOf(`${there}\n`) + col + (number >= 0 && col > number ? there.length - line.length : 0);
						if (place !== should) throw new Error(JSON.stringify([text, next, line, col, place, should]));
					}
				}
			}
		}
	});
	/** What is chosen, between « and », after somebody else wrote `now`. */
	const chosen = (was: string, now: string) => {
		const [text, anchor, head] = [was.replace(/[«»]/g, ""), was.indexOf("«"), was.indexOf("»") - 1];
		return [[anchor, head], [head, anchor]].map(([anchor, head]) => {
			const [range] = cursorsAfter([{ anchor: anchor!, head: head! }], textChanges(text, now), text);
			const [from, to] = [Math.min(range!.anchor, range!.head), Math.max(range!.anchor, range!.head)];
			return from === to ? `${now.slice(0, from)}|${now.slice(from)}` : `${now.slice(0, from)}«${now.slice(from, to)}»${now.slice(to)}`;
		});
	};
	test("a line that is chosen with its end stays chosen, and no line that others put in below it", () => {
		const both = (after: string) => [after, after];
		expect(chosen("«- aa\n»- bb\n- cc", "- aa\n- NEW\n- bb\n- cc")).toEqual(both("«- aa\n»- NEW\n- bb\n- cc"));
		expect(chosen("«- aa\n- bb\n»- cc", "- 0\n- aa\n- bb\n- NEW\n- cc")).toEqual(both("- 0\n«- aa\n- bb\n»- NEW\n- cc"));
		// With more words, another number, moved, last in the file, and among lines that say the same.
		expect(chosen("x\n«- aa\n»- bb\n", "x\n- aa too\n- bb\n")).toEqual(both("x\n«- aa too\n»- bb\n"));
		expect(chosen("«1. aa\n»2. bb\n", "1. NEW\n2. aa\n3. bb\n")).toEqual(both("1. NEW\n«2. aa\n»3. bb\n"));
		expect(chosen("- cc\n«- aa\n»- bb", "- bb\n- cc\n- aa")).toEqual(both("- bb\n- cc\n«- aa»"));
		expect(chosen("same\n«same\n»x\n", "same\nsame\nNEW\nx\n")).toEqual(both("same\n«same\n»NEW\nx\n"));
		// An empty line at the end of it, and what comes in behind that.
		expect(chosen("«- aa\n\n»- bb\n", "- aa\n\nNEW\n- bb\n")).toEqual(both("«- aa\n\n»NEW\n- bb\n"));
		expect(textChanges("a\n\nb\n", "a\n\nNEW\nb\n")).toEqual([{ start: 3, endPrev: 3, insert: "NEW\n" }]);
		// It is gone: nothing is chosen.
		expect(chosen("- x\n«- aa\n»- bb\n", "- x\n- bb\n")).toEqual(both("- x\n|- bb\n"));
	});
	test("a line that somebody else put into a block is that line, with its cursor and what is chosen, and one that is gone leaves nothing chosen", () => {
		const after = (was: string, now: string) => {
			const [text, at] = [was.replace("|", ""), was.indexOf("|")];
			const place = cursorAfter(at, textChanges(text, now), text);
			return `${now.slice(0, place)}|${now.slice(place)}`;
		};
		const wrapped = "a := 1;\n:IF x > 0;\n\tGetLot(x);\n:ENDIF;\nb := 2;\n";
		expect(after("a := 1;\nGetLot(x|);\nb := 2;\n", wrapped)).toBe(wrapped.replace("GetLot(x)", "GetLot(x|)"));
		expect(after("a := 1;\n|GetLot(x);\nb := 2;\n", wrapped)).toBe(wrapped.replace("GetLot(x)", "|GetLot(x)"));
		expect(after(wrapped.replace("GetLot(x)", "GetLot(x|)"), "a := 1;\nGetLot(x);\nb := 2;\n")).toBe("a := 1;\nGetLot(x|);\nb := 2;\n");
		// Also one of several that say the same: it is told by those around it.
		expect(after("Save();\na := 1;\nSave(|);\n", "Save();\n:IF x;\n\ta := 1;\n\tSave();\n:ENDIF;\n")).toBe("Save();\n:IF x;\n\ta := 1;\n\tSave(|);\n:ENDIF;\n");
		// Put into one further down.
		expect(after("Get|Lot(x);\na := 1;\nb := 2;\nc := 3;\n", "a := 1;\nb := 2;\nc := 3;\n:IF x;\n\tGetLot(x);\n:ENDIF;\n")).toBe("a := 1;\nb := 2;\nc := 3;\n:IF x;\n\tGet|Lot(x);\n:ENDIF;\n");
		// Within the indentation it stays there, as far as there is some.
		expect(after("\t\t|\tx := 1;\n", "\tx := 1;\n")).toBe("\t|x := 1;\n");
		const both = (after: string) => [after, after];
		expect(chosen("a := 1;\n«GetLot(x);\n»b := 2;\n", wrapped)).toEqual(both(wrapped.replace("\tGetLot(x);\n", "«\tGetLot(x);\n»")));
		// The line that is chosen goes, and the next one gets another number: none of that is chosen.
		for (const [was, now] of [["«nSum := 0;\n»:FOR i := 1 :TO 5;\n", ":FOR i := 1 :TO 10;\n"], ["- aa\n«- bb\n»- do 5 of these\n", "- aa\n- do 6 of these\n"], ["«a := 1;\n»x\n", "Save();\nx\n"]] as const)
			for (const got of chosen(was, now)) expect(got).not.toContain("«");
		// Of two lines the one that stays is chosen, whichever goes, and in what was rewritten the word that is still there.
		expect(chosen("«nSum := 0;\nGetLot(x);\n»:FOR i := 1 :TO 5;\n", "GetLot(x);\n:FOR i := 1 :TO 10;\n")).toEqual(both("«GetLot(x);\n»:FOR i := 1 :TO 10;\n"));
		expect(chosen("«GetLot(x);\nnSum := 0;\n»:FOR i := 1 :TO 5;\n", "GetLot(x);\n:FOR i := 1 :TO 10;\n")).toEqual(both("«GetLot(x);\n»:FOR i := 1 :TO 10;\n"));
		expect(chosen("«nSum := 0;\nGetLot(x);\n»b := 2;\n", "Save();\nGetLot(x);\nb := 2;\n")).toEqual(both("Save();\n«GetLot(x);\n»b := 2;\n"));
		expect(chosen("one «two» three", "ONE two THREE")).toEqual(both("ONE «two» THREE"));
	});
	test("of a word that is taken out the cursor is not in the next one, though both begin alike", () => {
		const after = (was: string, now: string) => {
			const [text, at] = [was.replace("|", ""), was.indexOf("|")];
			const place = cursorAfter(at, textChanges(text, now), text);
			return `${now.slice(0, place)}|${now.slice(place)}`;
		};
		expect([after("one two| three\n", "one three\n"), after("nTotal| + nTax;\n", "nTax;\n"), after("a := nTotal| + nTax;\n", "a := nTax;\n")]).toEqual(["one |three\n", "|nTax;\n", "a := |nTax;\n"]);
		expect(textChanges("one three", "one two three")).toEqual([{ start: 4, endPrev: 4, insert: "two " }]);
		// An emoji stays whole, and letters that are part of a word are told as such.
		expect([textChanges("a 🔴🔴 b", "a 🔴 b"), textChanges("report", "reports")]).toEqual([[{ start: 4, endPrev: 6, insert: "" }], [{ start: 6, endPrev: 6, insert: "s" }]]);
	});
	test("a line that was cut in two, or changed with a new one beside it, is told from other lines", () => {
		expect(textChanges("abcd\n", "abx\ncd\n")).toEqual([{ start: 2, endPrev: 2, insert: "x\n" }]);
		expect(textChanges("x := 1;\ny := 1;\n", "x := 2;\nNew();\ny := 2;\n")).toEqual([{ start: 5, endPrev: 6, insert: "2" }, { start: 8, endPrev: 8, insert: "New();\n" }, { start: 13, endPrev: 14, insert: "2" }]);
		// In a long list with one more at its beginning each item is that item with another number.
		const list = (first: string[]) => [...first, ...Array.from({ length: 120 }, (_, i) => `do ${i}`)].map((each, i) => `${i + 100}. ${each}\n`).join("");
		expect(textChanges(list([]), list(["new"]))).toHaveLength(121);
		// So much that is another that no line is looked for in it.
		const many = (word: string) => Array.from({ length: 200 }, (_, i) => `${word}${i} is a line\n`).join("");
		expect(textChanges(many("a"), many("b"))).toHaveLength(1);
	});
	test("of lines that were sorted none are chosen that were not before", () => {
		expect(chosen("«cc\naa\n»bb\n", "aa\nbb\ncc\n")).toEqual(["aa\n|bb\ncc\n", "aa\nbb\n|cc\n"]);
		expect(chosen("«aa\nbb»\ncc\n", "0\naa\nbb\ncc\n")).toEqual(["0\n«aa\nbb»\ncc\n", "0\n«aa\nbb»\ncc\n"]);
	});
	test("a cursor whose line is gone goes to the words of the next one, and one in a task stays in it when it is done", () => {
		const after = (was: string, now: string) => {
			const [text, at] = [was.replace("|", ""), was.indexOf("|")];
			const [{ head } = { head: -1 }] = cursorsAfter([{ anchor: at, head: at }], textChanges(text, now), text);
			return `${now.slice(0, head)}|${now.slice(head)}`;
		};
		expect(after("- [ ] do aa\n- [ ] do bb|\n- [ ] do cc", "- [ ] do aa\n- [ ] do cc")).toBe("- [ ] do aa\n- [ ] |do cc");
		expect([after("> 1. a\n> 2. b|\n> 3. c\n", "> 1. a\n> 2. c\n"), after("a|a\n## bb\n", "## bb\n"), after("aa\nb|b", "aa\n")]).toEqual(["> 1. a\n> 2. |c\n", "## |bb\n", "aa\n|"]);
		// At the beginning of its line it is at the beginning of the next.
		expect(after("- aa\n|- bb\n- cc\n", "- aa\n- cc\n")).toBe("- aa\n|- cc\n");
		expect([after("- [ ] do aa\n- [ ] do b|b\n", "- [x] do aa\n- [x] do bb\n"), after("- [ ] do b|b\n- [ ] do aa\n", "- [ ] do aa\n- [x] do bb\n"), after("1. [x] b|b\n2. [ ] aa\n", "1. [ ] aa\n2. [ ] bb\n")]).toEqual([
			"- [x] do aa\n- [x] do b|b\n",
			"- [ ] do aa\n- [x] do b|b\n",
			"1. [ ] aa\n2. [ ] b|b\n",
		]);
		// Two tasks that only differ in being done are told apart by where they are.
		expect(after("- [ ] a\n- [x] |a\nx\n", "new\n- [ ] a\n- [x] a\nx\n")).toBe("new\n- [ ] a\n- [x] |a\nx\n");
	});
	test("goes behind the marks of the line that undo changed when it was not there: in a box to tick the next letter made the task none", () => {
		const place = (was: string, now: string) => {
			const at = whereChanged(textChanges(was, now), now);
			return `${now.slice(0, at)}|${now.slice(at)}`;
		};
		expect(place("a\n- [x] task\n", "a\n- [ ] task\n")).toBe("a\n- [ ] |task\n");
		expect(place("> 2. two\n", "> 1. two\n")).toBe("> 1. |two\n");
	});
	test("stays there with a change before it and one after it, and what stands between is not replaced", () => {
		const text = "due\n\n| A |\n| --- |\n| a |\n\ndue\n\nend";
		const next = "paid\nnow\n\n| A |\n| --- |\n| a |\n\npaid\n\nend";
		const changes = textChanges(text, next);
		expect(changes.map(({ start, endPrev, insert }) => [text.slice(start, endPrev), insert])).toEqual([["due", "paid\nnow"], ["due", "paid"]]);
		expect(next.slice(placeAfter(text.indexOf("| a"), changes))).toStartWith("| a |");
		expect(placeAfter(text.length, changes)).toBe(next.length);
		// Any two texts: put in, the stretches give the new text; none is empty, and none holds half a character.
		let seed = 7;
		const random = (n: number) => ((seed = (seed * 16807) % 2147483647), seed % n);
		const lines = ["", "a", "b", "| a |", "\u{1F534} x", "\u{1F7E2} x"];
		const some = () => Array.from({ length: random(9) }, () => lines[random(lines.length)]!).join("\n");
		for (let i = 0; i < 20_000; i++) {
			const [was, now] = [some(), some()];
			let [out, at] = ["", 0];
			for (const { start, endPrev, insert } of textChanges(was, now)) {
				if (start < at || (start === endPrev && !insert) || !insert.isWellFormed() || !was.slice(start, endPrev).isWellFormed()) throw new Error(JSON.stringify([was, now]));
				out += was.slice(at, start) + insert;
				at = endPrev;
			}
			if (out + was.slice(at) !== now) throw new Error(JSON.stringify([was, now]));
		}
	});
});

describe("tickets that hang together", () => {
	const said = (of: DocFile, other: DocFile) => workLinkOf(of, other, "ticket").reason;
	test("say which of them waits, whichever of them names it", () => {
		const first = ticket("BIL-43", { blocks: ["BIL-44"] });
		const second = ticket("BIL-44", { blockedBy: ["BIL-43"] });
		for (const [a, b] of [[first, ticket("BIL-44")], [ticket("BIL-43"), second], [first, second]] as const) {
			expect(said(b, a)).toBe("blocks BIL-44");
			expect(said(a, b)).toBe("waits for BIL-43");
		}
		const one = ticket("BIL-1", { tickets: ["BIL-2"] });
		expect(said(one, ticket("BIL-2"))).toBe("related");
		expect(said(ticket("BIL-2"), one)).toBe("related");
	});
});

describe("a dialog with much to say", () => {
	test("has its question for a heading, and the rest below it", () => {
		expect(questionAndRest("Close out BIL-46: Turnover? Nothing stands in the way. Is it so?")).toEqual(["Close out BIL-46: Turnover?", "Nothing stands in the way. Is it so?"]);
		expect(questionAndRest("Three files differ. Take them?")).toEqual(["", "Three files differ. Take them?"]);
		const long = `${"word ".repeat(30)}? More.`;
		expect(questionAndRest(long)).toEqual(["", long]);
	});
});

describe("letters typed in a menu", () => {
	test("they are read as one word, so that Enter does not take the first entry instead", () => {
		const statuses = ["To Do", "In Progress", "Dropped", "Done"];
		const word = typedWord();
		let at = 0;
		for (const key of "done") {
			const found = typeAhead(statuses, at, word(key));
			if (found >= 0) at = found;
		}
		expect(statuses[at]).toBe("Done");
	});
});

describe("the tables of a script", () => {
	test("they are named by themselves where one document describes them all", () => {
		const all = { ...ticket("X"), ticket: undefined, group: "schema", name: "tables.md", path: "/ws/schema/tables.md", title: "tables", schemaObjects: ["ORDERS", "CUSTOMERS", "dbo.BILLING_LOG"] } as DocFile;
		const code = "SELECT ORDER_NO FROM ORDERS; INSERT INTO BILLING_LOG";
		expect(referencedSchemaTables(code, [all])).toEqual([all]);
		expect(referencedTableNames(code, [all])).toEqual(["ORDERS", "dbo.BILLING_LOG"]);
		expect(referencedTableNames("nothing", [{ ...all, schemaObjects: undefined, title: "", name: "ORDERS.md" } as DocFile])).toEqual(["ORDERS"]);
	});
});

describe("the second day's findings, on text", () => {
	test("a document's summary is its first sentence, also where a heading stands right over it", () => {
		expect(summaryOf("# MET-8: Bring it in\n\n## What is asked\n\n### Why\nSettings come later. More.\n\nLast words.")).toBe("Settings come later.");
		expect(summaryOf("# Title\n\n### Only a heading\n\nThe text.")).toBe("The text.");
	});
	test("the tickets of a cell stand whole, with how many more there are", () => {
		expect(ticketsCell(["MET-101", "MET-103"])).toBe("MET-101, MET-103");
		expect(ticketsCell(["MET-101", "MET-103", "MET-104", "MET-105"])).toBe("MET-101, MET-103 +2");
		expect(ticketsCell([])).toBe("—");
	});
	test("a ticket system's export is told from a table of this project", () => {
		expect(isTicketExport(parseCsv("Issue key,Summary,Status\nA-1,One,To Do\n"))).toBe(true);
		expect(isTicketExport(parseCsv("name,status,note\nA,active,x\n"))).toBe(false);
	});
	test("a description that begins with our own heading does not have it twice", () => {
		const [read] = ticketsFromTable(parseCsv('Issue key,Summary,Description\nA-1,One,"h2. What is asked\n\nTo do it."\n')).tickets;
		expect(read!.description).toBe("To do it.");
	});
	test("the category of a script's name is not the table called the same", () => {
		const begins = (line: string, word: string) => beginsScriptName(line, line.indexOf(word), line.indexOf(word) + word.length);
		expect(begins('ExecFunction("Instruments.InstrumentLib.GetInstr", {s});', "Instruments")).toBe(true);
		expect(begins(':INCLUDE "Instruments.InstrumentLib";', "Instruments")).toBe(true);
		expect(begins('sSql := "SELECT INSTRUMENTS.ID FROM INSTRUMENTS";', "INSTRUMENTS")).toBe(false);
		expect(begins('sSql := "SELECT dbo.INSTRUMENTS.ID";', "INSTRUMENTS")).toBe(false);
	});
	test("a query kept in the docs folder is no document that somebody forgot to link", () => {
		const of = (name: string): DocFile => ({ path: `/ws/docs/${name}`, name, group: "docs", exists: true });
		expect(orphanDocChecks([of("overdue.sql"), of("overdue.md")], new Set()).map((each) => each.path)).toEqual(["/ws/docs/overdue.md"]);
	});
	test("a match found in a table's row is found again in its cell, where a line break and a bar are one letter", () => {
		const raw = "a<br>due \\| b";
		expect(chosenInBox(raw, 5, 8)).toEqual([2, 5]);
		expect(chosenInBox(raw, 10, 11)).toEqual([6, 7]);
		// A match that goes on in the next cell has only its beginning here, and one that begins before it has nothing.
		expect(chosenInBox(raw, 5, 40)).toEqual([2, 2]);
		expect(chosenInBox(raw, -1, 3)).toBeNull();
		expect(chosenInCell(raw, "a\ndue | b", 2, 5)).toEqual([5, 8]);
		// The cell is written without the blanks that were typed before its words.
		expect(chosenInCell("due", "  due", 2, 5)).toEqual([0, 3]);
		expect(chosenInCell("", "", 0, 0)).toEqual([0, 0]);
	});
});

describe("the third day's findings, in tickets and documents", () => {
	test("columns of an export that hold something and are not read are named, and those left out on purpose are not", () => {
		const read = ticketsFromTable(
			parseCsv("Issue key,Summary,Assignee,Created,Custom field (Test site),Sprint goal,Environment,Comment\nBIL-1,Pad the numbers,Someone,2026-12-01,North,,High,Ask first\nBIL-2,Other,,,,,,\n"),
		);
		// "Sprint goal" holds nothing.
		expect(read.unread).toEqual(["Test site", "Environment"]);
		expect(read.asTheyStand).toBe(1);
		expect(importLeftOver(read)).toBe(" Not taken in: the columns Test site, Environment. A comment without a day came in as it stands, and may name somebody.");
		// Who asked for the names is not warned of one.
		expect(importLeftOver({ asTheyStand: 2 }, true)).toBe("");
		expect(importLeftOver({ unread: ["a", "b", "c", "d", "e", "f", "g"] })).toBe(" Not taken in: the columns a, b, c, d, e and 2 more.");
		expect(importLeftOver({})).toBe("");
		const { tickets, skipped, unread } = ticketsFromTable(parseCsv("Issue key,Summary,Reporter,Votes\nBIL-1,Pad,Someone,3\n"));
		expect([tickets.map(({ key }) => key), skipped, unread]).toEqual([["BIL-1"], 0, undefined]);
	});
	test("a review opens at the front matter where that changed, else at the first block that did", () => {
		const rows = [{ kind: "same" }, { kind: "same" }, { kind: "modified" }];
		expect(firstChangeIn(true, rows)).toBe("fm");
		// With the changed sections only, there may be no block at all.
		expect(firstChangeIn(true, [])).toBe("fm");
		expect(firstChangeIn(false, rows)).toBe("2");
		expect(firstChangeIn(false, rows.slice(0, 2))).toBe("");
	});
	test("the changes one goes through are the same with the rows between them hidden, and the columns' names are one", () => {
		const rows = [..."sms-mas+"].map((letter) => ({ kind: ({ s: "same", m: "modified", a: "added", "-": "same", "+": "added" } as Record<string, string>)[letter]! }));
		expect(changeStops(false, rows)).toEqual([1, 4, 7]);
		expect(changeStops(true, rows)).toEqual([-1, 1, 4, 7]);
		expect([changeStops(true, []), changeStops(false, rows.slice(0, 1))]).toEqual([[-1], []]);
	});
	test("of a long table the rows around a change are drawn, and not all that stand above it", () => {
		const whole = { from: 0, many: CSV_DRAWN };
		expect([rowsDrawn(whole, 3), rowsDrawn(whole, 50_000)]).toEqual([{ first: 0, last: 3 }, { first: 0, last: 500 }]);
		expect([partWith(499, whole, 50_000), partWith(-1, whole, 50_000)]).toEqual([whole, whole]);
		const far = partWith(49_998, whole, 50_000);
		// The last ones are as many as the first.
		expect(rowsDrawn(far, 50_000)).toEqual({ first: 49_500, last: 50_000 });
		const middle = partWith(1200, whole, 50_000);
		expect([rowsDrawn(middle, 50_000), partWith(1300, middle, 50_000)]).toEqual([{ first: 1100, last: 1600 }, middle]);
		expect([partWith(-1, middle, 50_000), partWith(1099, middle, 50_000)]).toEqual([whole, { from: 999, many: 500 }]);
		// With the rows that are the same put away there are fewer than stood above it.
		expect(rowsDrawn(far, 3)).toEqual({ first: 0, last: 3 });
	});
	test("what was added on one side has as much room across from it, so that both stay level", () => {
		const block = (height: number, under = 4) => ({ height, under });
		expect(levelHeights([block(40), block(28, 0), block(60)], [block(40), block(90), block(44)])).toEqual([
			{ left: 0, right: 0 },
			{ left: 94, right: 0 },
			{ left: 0, right: 60 },
		]);
	});
	test("new tickets lie as those that are there do, and only a project without any is asked", () => {
		const [folder, file] = [{ ticketFolder: "/ws/docs/tickets/BIL-1" }, {}];
		expect(formOfTickets([])).toBeNull();
		expect(formOfTickets([folder, folder, file])).toBe("folders");
		expect(formOfTickets([file, file, folder])).toBe("files");
	});
	test("a ticket's row says how far it is only once there is something to say", () => {
		const row = (status: string, done: number, total: number) => rowTally({ status, tasks: { done, total } });
		expect(row("To Do", 0, 5)).toBeNull();
		expect(row("To Do", 2, 5)).toEqual({ text: "2/5", open: false });
		expect(row("In Progress", 0, 5)).toEqual({ text: "0/5", open: false });
		expect(row("Done", 5, 5)).toBeNull();
		expect(row("Done", 4, 5)).toEqual({ text: "1 open", open: true });
		expect(row("Dropped", 1, 5)).toBeNull();
		expect(rowTally({ status: "Done" })).toBeNull();
	});
	test("a document in a folder that another one links to is not forgotten", () => {
		const doc = (name: string): DocFile => ({ path: `/ws/docs/${name}`, name, group: "docs", exists: true, title: name });
		const files = [doc("decisions/0001-units.md"), doc("decisions/old/0000-first.md"), doc("guide.md"), doc("notes/a.md")];
		const forgotten = (...links: string[]) => orphanDocChecks(files, new Set(links), { root: "/ws" }).map((each) => each.path.slice("/ws/docs/".length));
		expect(forgotten()).toHaveLength(4);
		expect(forgotten("/ws/docs/decisions/")).toEqual(["guide.md", "notes/a.md"]);
		// The docs folder itself, linked, leads to what lies in it and not to everything below.
		expect(forgotten("/ws/docs")).toEqual(["decisions/0001-units.md", "decisions/old/0000-first.md", "notes/a.md"]);
		expect(forgotten("/ws/docs/dec")).toHaveLength(4);
	});
});

describe("the fourth day's findings, in documents", () => {
	test("release notes and minutes are found by their version or day, and are not forgotten documents", () => {
		const doc = (name: string): DocFile => ({ path: `/ws/docs/${name}`, name, group: "docs", exists: true, title: name });
		const files = ["releases/5.1.md", "releases/v5.2.0-notes.md", "meetings/2027-04-08-new-boxes.md", "minutes/2027-04.md", "5.3.md", "guide/3-ways.md", "guide/2027.md", "guide/plan.md"].map(doc);
		// At the top of the docs folder there is no series, and a number alone is neither a version nor a day.
		expect(orphanDocChecks(files, new Set(), { root: "/ws" }).map((each) => each.path.slice("/ws/docs/".length))).toEqual(["5.3.md", "guide/3-ways.md", "guide/2027.md", "guide/plan.md"]);
	});
	test("registries that all lie in one folder of the project's own have it as their home, and others have none", () => {
		const table = (name: string, outside?: string) => ({ name, group: "registries" as const, exists: true, ...(outside ? { outside } : {}) });
		expect(homeOfRegistries([])).toBeUndefined();
		expect(homeOfRegistries([table("boxes.csv", "registry"), table("jobs.csv", "registry"), { name: "a.md", group: "docs", exists: true }])).toBe("registry");
		expect(homeOfRegistries([table("boxes.csv", "registry"), table("files.csv")])).toBeUndefined();
		expect(homeOfRegistries([table("boxes.csv", "registry"), table("jobs.csv", "docs/registry")])).toBeUndefined();
		expect(homeOfRegistries([table("files.csv")])).toBeUndefined();
		// The catalog of the usual folder is no registry.
		expect(homeOfRegistries([table("boxes.csv", "registry"), table("INDEX.md")])).toBe("registry");
	});
	test("a new decision goes where the project numbers its own, with the next number", () => {
		const doc = (name: string, group: DocFile["group"] = "docs", kind?: string): DocFile => ({ path: `/ws/docs/${group === "knowledge" ? "knowledge/" : ""}${name}`, name, group, exists: true, ...(kind ? { kind } : {}) });
		const own = [doc("decisions/0002-the-place.md"), doc("decisions/0010-two-people.md"), doc("decisions/README.md"), doc("guide.md")];
		expect(homeOfDecisions(own)).toEqual({ folder: "/ws/docs/decisions", last: "/ws/docs/decisions/0010-two-people.md" });
		expect(homeOfDecisions([doc("adr/0001-a.md")])?.folder).toBe("/ws/docs/adr");
		// None is numbered, they lie in two folders, the folder is for something else, or the knowledge base has some.
		expect(homeOfDecisions([doc("decisions/README.md")])).toBeUndefined();
		expect(homeOfDecisions([doc("decisions/0001-a.md"), doc("adr/0001-b.md")])).toBeUndefined();
		expect(homeOfDecisions([doc("chapters/01-start.md")])).toBeUndefined();
		expect(homeOfDecisions([...own, doc("decisions/0001-A.md", "knowledge", "decisions")])).toBeUndefined();
		expect(decisionFile(own.map((file) => file.name), "A Shipment, whole")).toEqual({ name: "0011-a-shipment-whole.md", number: 11 });
		expect(decisionFile(["001-Old.md"], "New One")).toEqual({ name: "002-New-One.md", number: 2 });
		// A day is no number, and one digit is.
		expect(homeOfDecisions([doc("decisions/2026-11-02-use-x.md"), doc("decisions/2026-12-01-use-y.md")])).toBeUndefined();
		expect(decisionFile(["1-first.md", "2-second.md"], "Third")).toEqual({ name: "3-third.md", number: 3 });
		expect(decisionFile([], "First One")).toEqual({ name: "0001-First-One.md", number: 1 });
	});
	test("a new decision has the form of the last one, with nothing of what that one says", () => {
		const next = { title: "Whole or not", number: 6, date: "2027-06-14", ticket: "LIMS-8" };
		expect(decisionLike("# 5. Settings\n\n2026-09\n\nA word about it.\n\n## Why\n\nBecause.\n\n```\n## not a heading\n```\n\n## What was decided\n\nThis.\n", next)).toBe("# 6. Whole or not\n\n2027-06\n\n## Why\n\n## What was decided\n");
		expect(decisionLike("# ADR 0005: Settings\n\n**Status:** Accepted\n**Date:** 2026-09-01\n**Decided by:** the team, on\n2026-09-02.\n\n## Context\n", next)).toBe("# ADR 0006: Whole or not\n\n**Status:** Proposed\n**Date:** 2027-06-14\n\n## Context\n");
		expect(decisionLike("---\ntitle: Settings\nstatus: accepted\nowner: x\n---\n\n# Settings\n\n## Status\n\nAccepted\n\n## Context\n", next)).toBe("---\ntitle: Whole or not\nstatus: proposed\n---\n\n# Whole or not\n\n## Status\n\nProposed\n\n## Context\n");
		expect(decisionLike("Only a line.\n", next)).toBeNull();
	});
});
