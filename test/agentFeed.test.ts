// What the agent's conversation shows of a turn (src/view/agent/feed.ts, ADR 0082).
import { describe, expect, test } from "bun:test";
import { changedSaid, feedOf, lookedSaid, type StepKind } from "../src/view/agent/feed";
import type { Entry } from "../src/view/agent/store";

let id = 0;
const step = (kind: StepKind, text: string): Entry => ({ id: ++id, role: "note", text, meta: `step:${kind}` });
const thought = (reasoning: string, more: Partial<Entry> = {}): Entry => ({ id: ++id, role: "agent", text: "", reasoning, ...more });
const said = (role: Entry["role"], text: string, more: Partial<Entry> = {}): Entry => ({ id: ++id, role, text, ...more });
const shown = (entries: Entry[], busy = false) =>
	feedOf(entries, busy).map((row) => (row.kind === "entry" ? `${row.entry.role}: ${row.entry.text}` : row.kind === "looked" ? `looked: ${lookedSaid(row.steps)}` : row.kind === "changed" ? `changed: ${changedSaid(row.steps).said}` : `thought: ${row.thoughts.join(" / ")}`));

describe("the agent's conversation", () => {
	test("a turn is its question, one line of thoughts, one of what it looked at, the files it changed and its answer", () => {
		const turn = [
			said("user", "Mend the price"),
			thought("Where is it?"),
			step("search", "Looked for “FindPrice”: 3 lines"),
			step("read", "Read Billing/PriceLib.ssl, lines 1-80"),
			step("read", "Read Billing/PriceLib.ssl, lines 81-140"),
			thought("The date is today's."),
			step("change", "Changed Billing/PriceLib.ssl  +1 −1"),
			step("check", "Checked Billing/PriceLib.ssl"),
			step("change", "Created tests/PriceLibTests.ssl  +40"),
			step("check", "Checked tests/PriceLibTests.ssl"),
			said("agent", "It compares with the order's date now."),
		];
		expect(shown(turn)).toEqual([
			"user: Mend the price",
			"thought: Where is it? / The date is today's.",
			"looked: Read 1 file, checked 2 files, searched once",
			"note: Changed Billing/PriceLib.ssl  +1 −1",
			"note: Created tests/PriceLibTests.ssl  +40",
			"agent: It compares with the order's date now.",
		]);
	});

	test("ninety steps after the last change are one line, and none of them is lost", () => {
		const steps = Array.from({ length: 90 }, (_, i) => step(i % 2 ? "check" : "read", `${i % 2 ? "Checked" : "Read"} Billing/PriceLib.ssl`));
		const rows = feedOf([said("user", "Go"), ...steps], true);
		expect(rows).toHaveLength(2);
		expect(rows[1]).toMatchObject({ kind: "looked", live: true });
		expect(rows[1]!.kind === "looked" && rows[1]!.steps).toHaveLength(90);
	});

	test("what went wrong and what the agent found out in between are never folded, and part one stretch from the next", () => {
		const found = "Two of them call it:\n\n- `Orders.Desk`\n- `Orders.Mail`";
		expect(shown([step("read", "Read a.ssl"), said("agent", found), step("read", "Read b.ssl"), said("note", "failed: no answer")])).toEqual(["looked: Read a.ssl", `agent: ${found}`, "looked: Read b.ssl", "note: failed: no answer"]);
		const long = "The date is the machine's and not the lab's. ".repeat(8);
		expect(shown([said("agent", long), step("read", "Read b.ssl")])).toEqual([`agent: ${long}`, "looked: Read b.ssl"]);
	});

	test("what the agent says on the way to its next step is a thought once it takes the step, and its answer is no such thing", () => {
		const turn = [said("user", "Which are dead?"), said("agent", "I'll read them all."), step("read", "Read a.ssl"), said("agent", "Let me read more files."), step("read", "Read b.ssl")];
		expect(shown([...turn, said("agent", "Let me read on.", { streaming: true })], true)).toEqual(["user: Which are dead?", "thought: I'll read them all. / Let me read more files.", "looked: Read 2 files", "agent: Let me read on."]);
		expect(shown([...turn, said("agent", "None."), said("user", "And the data sources?"), step("read", "Read c.ds")])).toEqual([
			"user: Which are dead?",
			"thought: I'll read them all. / Let me read more files.",
			"looked: Read 2 files",
			"agent: None.",
			"user: And the data sources?",
			"looked: Read c.ds",
		]);
	});

	test("the last words of a turn that is over stand, whatever it looked at after them", () => {
		const turn = [said("user", "Is it right?"), said("agent", "Let me look."), step("read", "Read a.ssl"), said("agent", "Yes: the date is the order's."), step("check", "Checked a.ssl")];
		expect(shown(turn)).toEqual(["user: Is it right?", "thought: Let me look.", "looked: Read a.ssl", "agent: Yes: the date is the order's.", "looked: Checked a.ssl"]);
		// While it is out it may have more to say, and the turn before it is over all the same.
		expect(shown(turn, true)).toEqual(["user: Is it right?", "thought: Let me look. / Yes: the date is the order's.", "looked: Read 1 file, checked 1 file"]);
		expect(shown([...turn, said("user", "And b?"), step("read", "Read b.ssl")], true)).toContain("agent: Yes: the date is the order's.");
	});

	test("the thoughts of a reply stand above it, and thinking shows as such until the first word", () => {
		const reply = thought("Hm.", { streaming: true });
		expect(feedOf([reply], true)).toMatchObject([{ kind: "thought", live: true }]);
		expect(feedOf([{ ...reply, text: "So:" }], true)).toMatchObject([{ kind: "thought", live: false }, { kind: "entry" }]);
	});

	test("a row keeps its place in the list while more is added to it, so that an opened line stays open", () => {
		const turn = [said("user", "Go"), thought("A"), step("read", "Read a.ssl"), step("read", "Read b.ssl")];
		const before = feedOf(turn, true).map((row) => row.id);
		expect(feedOf([...turn, thought("B"), step("check", "Checked b.ssl")], true).map((row) => row.id)).toEqual(before);
	});

	test("three changed files have a line each, and more of them are one line that says what they come to", () => {
		const changes = [step("change", "Changed Studies/StudyLib.ssl  +1 −12"), step("change", "Created Studies/PullLib.ssl  +370"), step("change", "Changed Tests/PullTests.ssl  +5 −5")];
		expect(feedOf(changes, false).map((row) => row.kind)).toEqual(["entry", "entry", "entry"]);
		const more = feedOf([...changes, step("change", "Changed docs/INDEX.md  +1"), said("agent", "It is split.")], false);
		expect(more.map((row) => row.kind)).toEqual(["changed", "entry"]);
		expect(more[0]!.kind === "changed" && changedSaid(more[0]!.steps)).toEqual({ said: "Changed 3 files, created 1", added: 377, removed: 17 });
		expect(changedSaid([changes[1]!]).said).toBe("Created 1 file");
		// Changed and changed back is no changed file: the list over the question box has none of it either.
		const back = step("change", "Changed Tests/ReportTests.ssl and changed it back");
		expect(changedSaid([...changes, back]).said).toBe("Changed 2 files, created 1");
		expect(changedSaid([back, back])).toEqual({ said: "Changed 2 files and changed them back", added: 0, removed: 0 });
	});
});
