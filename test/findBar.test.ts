import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bringFindBarBack } from "../src/view/editor/findBar";

/** An editor that hides its find bar as Monaco does: it looks at the bar only when its size has changed. */
function editorWith(bar: "none" | "shown" | "hidden", width = 376) {
	let size = { width, height: 571 };
	const sizes: number[] = [];
	return {
		sizes,
		bar: () => bar,
		getDomNode: () => ({ querySelector: (selector: string) => (selector === ".find-widget.hiddenEditor" && bar === "hidden" ? {} : null) }),
		getLayoutInfo: () => size,
		layout(next?: { width: number; height: number }) {
			if (!next || next.width === size.width) return;
			size = next;
			sizes.push(next.width);
			if (bar === "hidden") bar = "shown";
		},
	};
}

describe("a find bar after a document was in front of the code", () => {
	test("A find bar that is open but hidden is shown again, and the editor keeps its size", () => {
		const editor = editorWith("hidden");
		expect(bringFindBarBack(editor)).toBe(true);
		expect(editor.bar()).toBe("shown");
		expect(editor.sizes).toEqual([375, 376]);
	});

	test("Without one that is hidden, the editor is not measured again", () => {
		for (const bar of ["none", "shown"] as const) {
			const editor = editorWith(bar);
			expect(bringFindBarBack(editor)).toBe(false);
			expect(editor.sizes).toEqual([]);
		}
		// Nor while the editor itself is hidden: it is brought back when it is shown.
		expect(bringFindBarBack(editorWith("hidden", 0))).toBe(false);
	});

	test("It is brought back when the editor has its text again, not before", () => {
		const src = readFileSync(new URL("../src/view/editor/EditorGroup.tsx", import.meta.url), "utf8");
		const text = src.indexOf("ed.setModel(doc?.model ?? null);");
		expect(text).toBeGreaterThan(0);
		expect(src.indexOf("bringFindBarBack(ed)")).toBeGreaterThan(text);
	});
});
