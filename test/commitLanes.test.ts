// The lines beside the commits of the graph (ADR 0095).
import { describe, expect, test } from "bun:test";
import { commitLanes, LANE_COLOURS } from "../src/shared/commitLanes";

/** "d: b c" is a commit d with the parents b and c. */
const rows = (...said: string[]) => commitLanes(said.map((each) => ({ sha: each.split(":")[0]!, parents: each.split(":")[1]!.trim().split(" ").filter(Boolean) })));
const lines = (row: ReturnType<typeof commitLanes>[number]) => row.lines.map((line) => `${line.part} ${line.from}>${line.to}`).sort();

describe("the lanes of the graph", () => {
	test("[REQ-04] one branch is one line, which begins at the first commit and ends at the last", () => {
		const [c, b, a] = rows("c: b", "b: a", "a:");
		expect(lines(c!)).toEqual(["bottom 0>0"]);
		expect(lines(b!)).toEqual(["bottom 0>0", "top 0>0"]);
		expect(lines(a!)).toEqual(["top 0>0"]);
		expect(a!.below).toEqual([]);
		expect([c, b, a].map((row) => row!.lanes)).toEqual([1, 1, 1]);
	});

	test("[REQ-04] a merge opens a lane, which goes past the others and ends where the branch began", () => {
		const [m, x, y, a] = rows("m: a x", "x: y", "y: a", "a:");
		expect(lines(m!)).toEqual(["bottom 0>0", "bottom 0>1"]);
		expect(x!.at).toBe(1);
		expect(lines(x!)).toEqual(["bottom 1>1", "through 0>0", "top 1>1"]);
		expect(x!.colour).not.toBe(m!.colour);
		expect(y!.below.map((each) => each.lane)).toEqual([0, 1]);
		// Both lines come together at the commit both have.
		expect(lines(a!)).toEqual(["top 0>0", "top 1>0"]);
		expect(a!.at).toBe(0);
	});

	test("[REQ-04] a lane that has ended leaves no gap, and one that goes on moves up with its colour", () => {
		// The branch x ends at b, while z goes on past it.
		const list = rows("n: m z", "m: b x", "x: b", "b: a", "z: a", "a:");
		expect(lines(list[3]!)).toEqual(["bottom 0>0", "through 1>1", "top 0>0", "top 2>0"]);
		const shifted = rows("n: m x", "m: b z", "x: b", "b: a", "z: a", "a:");
		// x was in the second lane and z in the third: z moves into the second.
		expect(lines(shifted[3]!)).toContain("through 2>1");
		expect(shifted[4]!.at).toBe(1);
		expect(shifted[4]!.colour).toBe(shifted[1]!.lines.find((line) => line.part === "bottom" && line.to === 2)!.colour);
	});

	test("[REQ-04] a line a merge comes from that is there already is joined, and is not drawn twice", () => {
		// "main" was merged into the branch: its commit b is waited for by the first lane already.
		const [m, x, b] = rows("m: b x", "x: y b", "b: a", "y: a", "a:");
		expect(lines(x!)).toEqual(["bottom 1>0", "bottom 1>1", "through 0>0", "top 1>1"]);
		expect(b!.at).toBe(0);
		expect(m!.lanes).toBe(2);
	});

	test("[REQ-04] a list that stops before the first commit goes on below, and colours take turns", () => {
		const cut = rows("c: b", "b: a");
		expect(cut[1]!.below).toEqual([{ lane: 0, colour: 0 }]);
		const many = rows(`m: ${Array.from({ length: LANE_COLOURS + 2 }, (_, at) => `p${at}`).join(" ")}`);
		expect(new Set(many[0]!.lines.map((line) => line.colour)).size).toBe(LANE_COLOURS);
		expect(rows()).toEqual([]);
	});
});
