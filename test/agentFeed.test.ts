// What the agent's conversation shows of a turn (src/view/agent/feed.ts, ADR 0082).
import { describe, expect, test } from "bun:test";
import { changedSaid, feedOf, lookedSaid, type StepKind } from "../src/view/agent/feed";
import { keptByGit } from "../src/view/agent/keptByGit";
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

	test("what went wrong and what the agent writes in between are never folded, and part one stretch from the next", () => {
		expect(shown([step("read", "Read a.ssl"), said("agent", "Now the tests."), step("read", "Read b.ssl"), said("note", "failed: no answer")])).toEqual([
			"looked: Read a.ssl",
			"agent: Now the tests.",
			"looked: Read b.ssl",
			"note: failed: no answer",
		]);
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
	});
});

describe("the files the agent changed", () => {
	const file = (path: string, staged: "modified" | null, unstaged: "modified" | "untracked" | "conflict" | null) => ({ path, staged, unstaged });
	test("one that was staged or committed whole is kept, and nothing else is", () => {
		const changed = ["/p/staged", "/p/committed", "/p/part", "/p/ignored", "/p/new"];
		const before = [file("/p/staged", null, "modified"), file("/p/committed", null, "untracked"), file("/p/part", null, "modified")];
		const now = [file("/p/staged", "modified", null), file("/p/part", "modified", "modified")];
		expect(keptByGit(changed, before, now)).toEqual(["/p/staged", "/p/committed"]);
		expect(keptByGit(changed, now, now)).toEqual([]);
	});
});
