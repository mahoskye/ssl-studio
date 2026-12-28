// What is typed in a box of a view and in no document yet: a save, a close and the agent ask for it first (state.ts,
// `holdsPendingEdit`). A view whose box is not asked loses the text without a word, and that was found four times, in
// another view each time; so the last test here goes through all of them.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { TypedFor } from "../src/view/state";
import { typedBox } from "../src/view/typedBox";

const VIEW = resolve(import.meta.dir, "../src/view");
const read = (rel: string) => readFileSync(join(VIEW, rel), "utf8").replace(/\r\n/g, "\n");

/** Stands in for the app's rule: keeps what each view gave, and asks as a save does. */
const app = () => {
	const asked = new Map<() => void, (() => boolean) | undefined>();
	const open = new Set<(() => boolean) | undefined>();
	return {
		hold: (commit: () => void, typed?: () => boolean, what?: TypedFor) => (asked.set(commit, typed), open.add(what?.open), () => void asked.delete(commit)),
		open: () => [...open].some((is) => is?.()),
		save: () => [...asked.keys()].forEach((commit) => commit()),
		holding: () => [...asked.values()].some((typed) => typed?.()),
	};
};

describe("what is typed in a box is handed over before a save", () => {
	test("the text typed is taken, and nothing where none was typed", () => {
		const { hold, save, holding } = app();
		const box = typedBox(hold);
		const taken: string[] = [];
		const field = { value: "", isConnected: true };
		box.show(field, "1.20", (typed) => void taken.push(typed));
		expect([field.value, holding()]).toEqual(["1.20", false]);
		save();
		expect(taken).toEqual([]);
		field.value = "1.35";
		expect(holding()).toBe(true);
		save();
		expect(taken).toEqual(["1.35"]);
	});

	test("somebody is at a box from when it is drawn until it is gone, with nothing typed in it too", () => {
		const { hold, open, holding } = app();
		const box = typedBox(hold);
		const field = { value: "", isConnected: true };
		expect(open()).toBe(false);
		box.show(field, "1.20", () => {});
		expect([open(), holding()]).toEqual([true, false]);
		box.done();
		expect(open()).toBe(false);
		box.show(field, "1.20", () => {});
		field.isConnected = false;
		expect(open()).toBe(false);
	});

	test("a box that is gone is not asked, and the next one is", () => {
		const { hold, save } = app();
		const box = typedBox(hold);
		const taken: string[] = [];
		const [first, second] = [{ value: "", isConnected: true }, { value: "", isConnected: true }];
		box.show(first, "north", (typed) => void taken.push(`first ${typed}`));
		first.value = "north gauge";
		first.isConnected = false;
		save();
		box.show(second, "south", (typed) => void taken.push(`second ${typed}`));
		second.value = "south gauge";
		save();
		expect(taken).toEqual(["second south gauge"]);
		box.release();
		save();
		expect(taken).toHaveLength(1);
	});

	test("a line end the box makes its own is not typed text", () => {
		const { hold, holding } = app();
		let kept = "";
		const area = { isConnected: true, get value() { return kept; }, set value(text: string) { kept = text.replace(/\r\n/g, "\n"); } };
		typedBox(hold).show(area, "a := 1;\r\nb := 2;", () => {});
		expect(holding()).toBe(false);
	});

	test("words that no document takes are not dropped: they are given back when the box goes", () => {
		const given: string[] = [];
		const { hold, save } = app();
		const box = typedBox(hold, { lost: (typed) => void given.push(typed) });
		const refused = () => {};
		const line = { value: "", isConnected: true };
		box.show(line, "nLevel := 1;", refused);
		line.value = "nLevel := 2;";
		save();
		box.look();
		expect(given).toEqual([]);
		// The view was drawn again without it.
		line.isConnected = false;
		box.look();
		box.look();
		expect(given).toEqual(["nLevel := 2;"]);
		// The view goes with it, and one that was shut by whoever typed in it has nothing to give.
		const [second, third] = [{ value: "", isConnected: true }, { value: "", isConnected: true }];
		box.show(second, "", refused);
		second.value = "RainSum();";
		box.done();
		box.show(third, "", refused);
		third.value = "WellDepth();";
		box.release();
		expect(given).toEqual(["nLevel := 2;", "WellDepth();"]);
	});

	test("every view with a box that is written when it is left takes part", () => {
		const files = (dir: string): string[] => readdirSync(join(VIEW, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".tsx") ? [join(dir, e.name).replace(/\\/g, "/")] : []));
		// Boxes whose text is in no document: how far the graph goes, what is looked for, a filter.
		const noDocument = ["FilterBox.tsx", "graph/Finder.tsx", "graph/GraphView.tsx", "panels/Search.tsx"];
		const boxes = files("").filter((file) => /\bonBlur=/.test(read(file)) && !noDocument.includes(file));
		expect(boxes.filter((file) => !/typedBox\(holdsPendingEdit,|holdsPendingEdit\(|hold: holdsPendingEdit/.test(read(file)))).toEqual([]);
		expect(boxes).toContain("plan/PlanView.tsx");
	});

	test("a field that is written when it is left says when it has the caret", () => {
		for (const [file, field, times] of [["panels/Palette.tsx", "field", 2], ["plan/PlanCodeDrilldown.tsx", "scripts", 1]] as const) {
			const its = read(file);
			for (const here of [true, false]) expect(its.split(`${field}.at(${here})`)).toHaveLength(times + 1);
		}
		expect(read("plan/PlanAssistant.tsx")).toContain("onFocus={ctl.handleFocus}");
		expect(read("panels/MarkdownInspector.tsx")).toContain("open: () => Boolean(box) && document.activeElement === box && document.hasFocus()");
	});

	test("the boxes of a line, a condition, a property and a step's words hand over what they hold", () => {
		const blocks = read("blocks/BlocksView.tsx");
		expect(blocks.match(/opened\(el, untrack\(\(\) => [^,]+\), \(typed\) => commit(?:Edit|Condition)\((?:p|props)\.node, typed, true\)/g)).toHaveLength(3);
		const inspector = read("panels/MarkdownInspector.tsx");
		expect(inspector).toContain('box.show(el, untrack(() => editingProp()?.draft ?? ""), commit);');
		// To the document the box was opened on: by the time a change of tab asks, another one may be in front.
		expect(inspector).toContain("if (cur) commitInlinePropertyEdit(cur.key, cur.value, typed, cur.isDate, openedOn);");
		expect(read("plan/PlanView.tsx")).toContain("typed.show(el, initial, take);");
	});
});
