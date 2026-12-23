// Guards Monaco and CodeMirror text editors against a stray newline after Enter
// in a rename box, QuickPick, or dialog shifts focus back to the editor before
// the trailing `beforeinput` / `keypress` arrives.
import { describe, expect, test } from "bun:test";
import { installEditorEnterGuard, isEditorInputTarget, isLineBreakBeforeInput, STRAY_ENTER_WINDOW_MS } from "../src/view/editor/enterGuard";

class FakeNode {
	parentElement: FakeNode | null = null;
	tag: string;
	classes: Set<string>;
	constructor(tag: string, ...classes: string[]) {
		this.tag = tag.toLowerCase();
		this.classes = new Set(classes);
	}
	append<T extends FakeNode>(child: T): T {
		child.parentElement = this;
		return child;
	}
	matches(selector: string): boolean {
		return selector.split(",").some((part) => {
			const trimmed = part.trim();
			const match = /^([a-z0-9-]*)((?:\.[a-z0-9_-]+)*)$/i.exec(trimmed);
			if (!match) return false;
			const [, tag, clsStr] = match;
			if (tag && tag.toLowerCase() !== this.tag) return false;
			const req = (clsStr ?? "").split(".").filter(Boolean);
			return req.every((c) => this.classes.has(c));
		});
	}
	closest(selector: string): FakeNode | null {
		let cur: FakeNode | null = this;
		while (cur) {
			if (cur.matches(selector)) return cur;
			cur = cur.parentElement;
		}
		return null;
	}
}

class FakeRoot {
	private listeners = new Map<string, { fn: EventListener; capture: boolean }[]>();
	addEventListener(type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) {
		if (typeof fn !== "function") return;
		const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
		const list = this.listeners.get(type) ?? [];
		list.push({ fn, capture });
		this.listeners.set(type, list);
	}
	removeEventListener(type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) {
		if (typeof fn !== "function") return;
		const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
		const list = this.listeners.get(type);
		if (!list) return;
		this.listeners.set(
			type,
			list.filter((entry) => entry.fn !== fn || entry.capture !== capture),
		);
	}
	dispatch(type: string, event: Record<string, unknown>) {
		let prevented = false;
		let stopped = false;
		const wrapped = {
			...event,
			preventDefault: () => {
				prevented = true;
			},
			stopImmediatePropagation: () => {
				stopped = true;
			},
		};
		const list = [...(this.listeners.get(type) ?? [])];
		for (const entry of list) {
			expect(entry.capture).toBe(true);
			entry.fn(wrapped as unknown as Event);
			if (stopped) break;
		}
		return { prevented, stopped };
	}
}

function buildEditorDom() {
	const monaco = new FakeNode("div", "monaco-editor");
	const nativeEdit = monaco.append(new FakeNode("div", "native-edit-context"));
	const textArea = monaco.append(new FakeNode("textarea", "inputarea"));
	const renameBox = monaco.append(new FakeNode("div", "monaco-editor", "rename-box"));
	const renameInput = renameBox.append(new FakeNode("input", "rename-input"));
	const findWidget = monaco.append(new FakeNode("div", "find-widget"));
	const findTextarea = findWidget.append(new FakeNode("textarea", "input"));

	const quickPick = new FakeNode("div", "quickpick");
	const quickInput = quickPick.append(new FakeNode("input"));

	const cmEditor = new FakeNode("div", "cm-editor");
	const cmContent = cmEditor.append(new FakeNode("div", "cm-content"));
	const cmTableWrap = cmContent.append(new FakeNode("div", "cm-md-table-wrap"));
	const cmTableCell = cmTableWrap.append(new FakeNode("textarea", "cm-tbl-cell-input"));

	return { monaco, nativeEdit, textArea, renameBox, renameInput, findWidget, findTextarea, quickPick, quickInput, cmEditor, cmContent, cmTableCell };
}

describe("editorEnterGuard", () => {
	test("distinguishes editor text surfaces from rename boxes, find widgets, quick pick, and embedded cells", () => {
		const dom = buildEditorDom();
		expect(isEditorInputTarget(dom.nativeEdit as unknown as EventTarget)).toBe(true);
		expect(isEditorInputTarget(dom.textArea as unknown as EventTarget)).toBe(true);
		expect(isEditorInputTarget(dom.cmContent as unknown as EventTarget)).toBe(true);
		expect(isEditorInputTarget(dom.renameInput as unknown as EventTarget)).toBe(false);
		expect(isEditorInputTarget(dom.renameBox as unknown as EventTarget)).toBe(false);
		expect(isEditorInputTarget(dom.findTextarea as unknown as EventTarget)).toBe(false);
		expect(isEditorInputTarget(dom.quickInput as unknown as EventTarget)).toBe(false);
		expect(isEditorInputTarget(dom.cmTableCell as unknown as EventTarget)).toBe(false);
		expect(isLineBreakBeforeInput({ inputType: "insertParagraph", data: null })).toBe(true);
		expect(isLineBreakBeforeInput({ inputType: "insertLineBreak", data: null })).toBe(true);
		expect(isLineBreakBeforeInput({ inputType: "insertText", data: "\n" })).toBe(true);
		expect(isLineBreakBeforeInput({ inputType: "insertText", data: "a" })).toBe(false);
	});

	test("drops trailing beforeinput and keypress newlines in Monaco after Enter in F2 rename or QuickPick", () => {
		const dom = buildEditorDom();
		const root = new FakeRoot();
		let clock = 1000;
		const dispose = installEditorEnterGuard(root, () => clock);
		try {
			// F2 Rename Enter -> focus returns to .native-edit-context -> trailing beforeinput/keypress arrives.
			root.dispatch("keydown", { key: "Enter", target: dom.renameInput });
			clock += 12;
			const biRename = root.dispatch("beforeinput", { inputType: "insertParagraph", data: null, target: dom.nativeEdit });
			expect(biRename.prevented).toBe(true);
			expect(biRename.stopped).toBe(true);
			const kpRename = root.dispatch("keypress", { key: "Enter", target: dom.nativeEdit });
			expect(kpRename.prevented).toBe(true);
			expect(kpRename.stopped).toBe(true);

			// Non-newline beforeinput (e.g. typing a character right away) is never blocked.
			const normalChar = root.dispatch("beforeinput", { inputType: "insertText", data: "x", target: dom.nativeEdit });
			expect(normalChar.prevented).toBe(false);

			// QuickPick Ctrl+G Enter -> setTimeout(0) moves cursor -> trailing insertLineBreak arrives on native-edit-context or textarea.
			clock += 500;
			root.dispatch("keydown", { key: "Enter", target: dom.quickInput });
			clock += 20;
			const biGoto = root.dispatch("beforeinput", { inputType: "insertLineBreak", data: null, target: dom.nativeEdit });
			expect(biGoto.prevented).toBe(true);
			expect(biGoto.stopped).toBe(true);
			const biFallback = root.dispatch("beforeinput", { inputType: "insertLineBreak", data: null, target: dom.textArea });
			expect(biFallback.prevented).toBe(true);
			const biCm = root.dispatch("beforeinput", { inputType: "insertParagraph", data: null, target: dom.cmContent });
			expect(biCm.prevented).toBe(true);
		} finally {
			dispose();
		}
	});

	test("disarms immediately on a genuine Enter inside the editor, after the window expires, and ignores non-editor targets and IME", () => {
		const dom = buildEditorDom();
		const root = new FakeRoot();
		let clock = 2000;
		const dispose = installEditorEnterGuard(root, () => clock);
		try {
			// Enter in rename box arms the guard, then fast typist presses Enter inside the editor 15ms later.
			root.dispatch("keydown", { key: "Enter", target: dom.renameInput });
			clock += 15;
			root.dispatch("keydown", { key: "Enter", target: dom.nativeEdit });
			const realNewline = root.dispatch("beforeinput", { inputType: "insertParagraph", data: null, target: dom.nativeEdit });
			expect(realNewline.prevented).toBe(false);
			expect(realNewline.stopped).toBe(false);

			// Enter in Find widget never blocks beforeinput targeting the Find widget itself.
			root.dispatch("keydown", { key: "Enter", target: dom.findTextarea });
			clock += 5;
			const findInput = root.dispatch("beforeinput", { inputType: "insertLineBreak", data: null, target: dom.findTextarea });
			expect(findInput.prevented).toBe(false);

			// After the guard window expires, standalone beforeinput passes through.
			clock += STRAY_ENTER_WINDOW_MS + 1;
			const afterWindow = root.dispatch("beforeinput", { inputType: "insertParagraph", data: null, target: dom.nativeEdit });
			expect(afterWindow.prevented).toBe(false);

			// IME composition Enter never arms the guard.
			root.dispatch("keydown", { key: "Enter", isComposing: true, target: dom.renameInput });
			clock += 5;
			const imeLine = root.dispatch("beforeinput", { inputType: "insertParagraph", data: null, target: dom.nativeEdit });
			expect(imeLine.prevented).toBe(false);
		} finally {
			dispose();
		}
	});
});
