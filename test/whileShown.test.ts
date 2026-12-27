import { describe, expect, test } from "bun:test";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { readFileSync } from "node:fs";
import { whileShown } from "../src/view/whileShown";

describe("a view that stays mounted works nothing out while another one is shown", () => {
	test("out of sight nothing is read, and shown again it is read once, as it is then", () => {
		let reads = 0;
		const seen: number[] = [];
		const { setShown, setSaved, dispose } = createRoot((dispose) => {
			const [shown, setShown] = createSignal(false);
			const [saved, setSaved] = createSignal(1);
			const value = whileShown(shown, () => (reads++, saved()), 0);
			createEffect(value, (now) => void seen.push(now));
			return { setShown, setSaved, dispose };
		});
		flush();
		expect([reads, seen]).toEqual([0, [0]]);
		setShown(true);
		flush();
		expect([reads, seen]).toEqual([1, [0, 1]]);
		setSaved(2);
		flush();
		expect([reads, seen]).toEqual([2, [0, 1, 2]]);
		setShown(false);
		flush();
		for (const n of [3, 4, 5]) (setSaved(n), flush());
		// Three saves behind another view: nobody asked, and what hangs on it did not run.
		expect([reads, seen]).toEqual([2, [0, 1, 2]]);
		setShown(true);
		flush();
		expect([reads, seen]).toEqual([3, [0, 1, 2, 5]]);
		dispose();
	});

	test("the call graph asks for the documents that way wherever it goes through every script (source only: the view needs a layout to run)", () => {
		const src = readFileSync("src/view/graph/GraphView.tsx", "utf8");
		expect(src).toContain("const docsInSight = whileShown<readonly DocFile[]>(isGraphView, docs, []);");
		expect(src).toContain("() => [graph(), docsInSight()] as const,");
		expect(src.split("const governingDocsByScript = createMemo(")[1]!.slice(0, 200)).toContain("const allDocs = docsInSight();");
	});
});
