// The keyboard after a button that went away with its work (REQ of the shell: it is never on nothing).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { bringKeyboardBack, keepKeyboard, keyboardIsLost } from "../src/view/keyboardHome";

/** As much of an element as is asked for: a tag, what is in it, and whether it can be seen and pressed. */
class Part {
	parentElement: Part | null = null;
	children: Part[] = [];
	disabled = false;
	shown = true;
	tabIndex: number;
	constructor(readonly tag: string, ...children: Part[]) {
		this.tabIndex = ["button", "textarea", "input"].includes(tag) ? 0 : -1;
		for (const child of children) this.add(child);
	}
	add(child: Part) {
		child.parentElement = this;
		this.children.push(child);
		return child;
	}
	/** What had the keyboard hears that it goes, and where to. */
	leave(to: Part | null) {
		for (const run of heard.get("focusout") ?? []) run({ target: this, relatedTarget: to });
	}
	remove() {
		this.parentElement!.children = this.parentElement!.children.filter((each) => each !== this);
		this.parentElement = null;
		// The browser's own rule: what had the keyboard is gone, so the page has it.
		if (page.activeElement === this) page.activeElement = page.body;
	}
	get isConnected(): boolean {
		return this === page.body || Boolean(this.parentElement?.isConnected);
	}
	contains(other: Part) {
		for (let at: Part | null = other; at; at = at.parentElement) if (at === this) return true;
		return false;
	}
	matches(selector: string) {
		return selector.startsWith(":disabled") ? this.disabled : selector.split(", ").includes(this.tag) || (this.tabIndex === 0 && selector.includes('[tabindex="0"]'));
	}
	getClientRects() {
		return this.shown && this.isConnected ? [{}] : [];
	}
	querySelectorAll(selector: string): Part[] {
		return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
	}
	focus() {
		page.activeElement?.leave?.(this);
		page.activeElement = this;
		for (const run of heard.get("focusin") ?? []) run({ target: this });
	}
}

let heard = new Map<string, Set<(e: any) => void>>();
const page: any = {
	addEventListener: (type: string, run: (e: any) => void) => void heard.set(type, (heard.get(type) ?? new Set()).add(run)),
	removeEventListener: (type: string, run: (e: any) => void) => void heard.get(type)?.delete(run),
};
const press = (key: string, more = {}) => {
	let stopped = false;
	for (const run of heard.get("keydown") ?? []) run({ key, preventDefault: () => (stopped = true), ...more });
	return stopped;
};

const had = { document: (globalThis as any).document, HTMLElement: (globalThis as any).HTMLElement };
let end = () => {};
let branch: Part, push: Part, box: Part, head: Part;
beforeEach(() => {
	Object.assign(globalThis, { document: page, HTMLElement: Part });
	heard = new Map();
	page.body = new Part("body");
	page.activeElement = page.body;
	end = keepKeyboard();
	head = new Part("div", (branch = new Part("button")), (push = new Part("button")));
	page.body.add(new Part("section", head, (box = new Part("textarea"))));
});
afterEach(() => {
	end();
	Object.assign(globalThis, had);
});

describe("the keyboard is not left on nothing", () => {
	test("a button that goes away hands it to its neighbour, at the next key or when it is told to", () => {
		push.focus();
		expect(keyboardIsLost()).toBe(false);
		push.remove();
		expect(keyboardIsLost()).toBe(true);
		press("Tab");
		expect(page.activeElement).toBe(branch);
		expect(keyboardIsLost()).toBe(false);
	});

	test("in a list it is the row that stands there now, or with Shift+Tab the one before, and Tab goes no further than that", () => {
		const rows = Array.from({ length: 8 }, () => new Part("button"));
		const list = page.body.add(new Part("div", ...rows));
		rows[4]!.focus();
		rows[4]!.remove();
		expect(press("Tab")).toBe(true);
		expect(rows.indexOf(page.activeElement)).toBe(5);
		rows[5]!.remove();
		expect(press("Tab", { shiftKey: true })).toBe(true);
		expect(rows.indexOf(page.activeElement)).toBe(3);
		// The last one leaves it to the one before.
		rows[7]!.focus();
		rows[7]!.remove();
		expect(press("ArrowUp")).toBe(false);
		expect(rows.indexOf(page.activeElement)).toBe(6);
		expect(list.children).toHaveLength(5);
	});

	test("a shortcut, and words that were selected elsewhere since, are left alone", () => {
		push.focus();
		push.remove();
		press("Control");
		press("c", { ctrlKey: true });
		expect(page.activeElement).toBe(page.body);
		for (const run of heard.get("pointerdown") ?? []) run({ target: head });
		press("a");
		expect(page.activeElement).toBe(page.body);
	});

	test("a whole row that goes away leaves it to what is around the row", () => {
		push.focus();
		head.remove();
		page.activeElement = page.body;
		expect(bringKeyboardBack()).toBe(true);
		expect(page.activeElement).toBe(box);
	});

	test("a button that is greyed out, or hidden, has lost it too, and is not where it goes", () => {
		push.focus();
		push.disabled = true;
		branch.shown = false;
		page.activeElement = page.body;
		expect(bringKeyboardBack()).toBe(true);
		expect(page.activeElement).toBe(box);
	});

	test("Enter was meant for the button that is gone: it presses no other one, and a letter goes into a text", () => {
		push.focus();
		push.remove();
		expect(press("Enter")).toBe(true);
		expect(page.activeElement).toBe(branch);
		// From now on it is an Enter as any other.
		expect(press("Enter")).toBe(false);

		// Nor is it typed into a text that stands beside it.
		branch.remove();
		expect(press(" ")).toBe(true);
		expect(page.activeElement).toBe(box);
		const other = page.body.add(new Part("button"));
		page.body.children.reverse();
		other.focus();
		other.remove();
		head.remove();
		expect(press("a")).toBe(false);
		expect(page.activeElement).toBe(box);
	});

	test("a box that a click beside everything closes was left, and not lost: the next letter goes nowhere", async () => {
		// A table's cell: it is there only while it is written in, and there are buttons beside it.
		box.focus();
		for (const run of heard.get("pointerdown") ?? []) run({ target: page.body });
		box.leave(null);
		box.remove();
		expect(keyboardIsLost()).toBe(false);
		press("Q");
		expect(page.activeElement).toBe(page.body);
		// A button that is pressed has the keyboard first, and loses it as its work is done.
		for (const run of heard.get("pointerdown") ?? []) run({ target: push });
		push.focus();
		await new Promise((done) => setTimeout(done, 1));
		push.leave(null);
		push.remove();
		expect(keyboardIsLost()).toBe(true);
		press("Tab");
		expect(page.activeElement).toBe(branch);
	});

	test("a click beside everything is no loss: the element is there, and nothing jumps back to it", () => {
		push.focus();
		page.activeElement = page.body;
		expect(keyboardIsLost()).toBe(false);
		press("ArrowDown");
		expect(page.activeElement).toBe(page.body);
		// And what has the keyboard keeps it.
		box.focus();
		branch.remove();
		press("a");
		expect(page.activeElement).toBe(box);
	});
});
