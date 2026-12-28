// The keyboard after a button that went away with its work (REQ of the shell: it is never on nothing).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { afterPress, bringKeyboardBack, keepKeyboard, keyboardIsGreyed, keyboardIsLost, leaveNotice } from "../src/view/keyboardHome";

/** As much of an element as is asked for: a tag, what is in it, and whether it can be seen and pressed. */
class Part {
	parentElement: Part | null = null;
	children: Part[] = [];
	shown = true;
	tabIndex: number;
	/** What it is called in the page's selectors besides its tag, such as `.toasts`. */
	names: string[] = [];
	/** What it says, or what a screen reader says of it. */
	textContent = "";
	label: string | null = null;
	chosen = false;
	#disabled = false;
	constructor(readonly tag: string, ...children: Part[]) {
		this.tabIndex = ["button", "textarea", "input"].includes(tag) ? 0 : -1;
		for (const child of children) this.add(child);
	}
	get tagName() {
		return this.tag.toUpperCase();
	}
	get disabled() {
		return this.#disabled;
	}
	/** As the browser does it: what is greyed out has the keyboard no more, and nobody is told but who watches it. */
	set disabled(is: boolean) {
		this.#disabled = is;
		if (is && page.activeElement === this) page.activeElement = page.body;
		for (const each of watching) if (each.parts.has(this)) each.told();
	}
	called(...names: string[]) {
		this.names = names;
		return this;
	}
	select() {
		this.chosen = true;
	}
	getAttribute(name: string) {
		return name === "aria-label" ? this.label : null;
	}
	closest(selector: string): Part | null {
		return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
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
		const each = selector.split(", ");
		const zero = '[tabindex="0"]';
		return selector.startsWith(":disabled") ? this.disabled : each.includes(this.tag) || each.some((one) => (one.endsWith(zero) ? this.tabIndex === 0 && ["", ...this.names].includes(one.slice(0, -zero.length)) : this.names.includes(one)));
	}
	getClientRects() {
		return this.shown && this.isConnected ? [{}] : [];
	}
	querySelectorAll(selector: string): Part[] {
		return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
	}
	focus() {
		if (this.disabled) return;
		page.activeElement?.leave?.(this);
		page.activeElement = this;
		for (const run of heard.get("focusin") ?? []) run({ target: this });
	}
}

/** Who watches a button for being greyed out. */
let watching: Watch[] = [];
class Watch {
	parts = new Set<Part>();
	constructor(readonly told: () => void) {
		watching.push(this);
	}
	observe(part: Part) {
		this.parts.add(part);
	}
	disconnect() {
		this.parts.clear();
	}
}
let heard = new Map<string, Set<(e: any) => void>>();
const page: any = {
	addEventListener: (type: string, run: (e: any) => void) => void heard.set(type, (heard.get(type) ?? new Set()).add(run)),
	removeEventListener: (type: string, run: (e: any) => void) => void heard.get(type)?.delete(run),
};
const press = (key: string, more = {}) => {
	let stopped = false;
	for (const run of heard.get("keydown") ?? []) run({ key, preventDefault: () => (stopped = true), stopPropagation: () => (kept = true), ...more });
	return stopped;
};
/** The same key held down: whether it does nothing, not even in an editor that listens for keys itself. */
let kept = false;
const holds = (key: string) => {
	kept = false;
	return press(key, { repeat: true }) && kept;
};

/** What has the keyboard, by the name a test gives it. */
const at = () => (page.activeElement === page.body ? "nothing" : (page.activeElement.names.at(-1) ?? page.activeElement.tag));
/** The mouse's button goes down or up, or what it is on is clicked. A drag of the browser's own ends in "pointercancel". */
const mouse = (type: "pointerdown" | "pointerup" | "pointercancel" | "click", target: Part) => heard.get(type)?.forEach((run) => run({ target }));
/** A whole click: the button around what is hit has the keyboard before it does anything. */
const click = async (target: Part, does = () => {}) => {
	mouse("pointerdown", target);
	target.closest("button")!.focus();
	mouse("pointerup", target);
	mouse("click", target);
	does();
	await new Promise((done) => setTimeout(done, 1));
};

/** Of one tag, for `instanceof`. */
const only = (tag: string) => ({ [Symbol.hasInstance]: (part: unknown) => part instanceof Part && part.tag === tag });
const PAGE = { document: page, HTMLElement: Part, Element: Part, HTMLButtonElement: only("button"), HTMLInputElement: only("input"), MutationObserver: Watch };
const had = Object.fromEntries(Object.keys(PAGE).map((name) => [name, (globalThis as any)[name]]));
let end = () => {};
let branch: Part, push: Part, box: Part, head: Part;
beforeEach(() => {
	Object.assign(globalThis, PAGE);
	heard = new Map();
	watching = [];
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
		await click(push);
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

describe("a notice is no place to work in", () => {
	let notice: Part, undo: Part, cross: Part, asked: number;
	beforeEach(() => {
		asked = 0;
		notice = new Part("div", (undo = new Part("button").called("Undo there too")), (cross = new Part("button").called("Dismiss")));
		page.body.add(new Part("div", notice).called(".toasts"));
	});
	const leave = () => leaveNotice(() => asked++);

	test("its button gives the keyboard back to what had it before, however many of its buttons had it since", () => {
		box.focus();
		cross.focus();
		undo.focus();
		leave();
		expect([at(), asked]).toEqual(["textarea", 0]);
		// Gone while it has it, by its cross or in time: the same.
		cross.focus();
		notice.remove();
		page.activeElement = page.body;
		leave();
		expect([at(), asked]).toEqual(["textarea", 0]);
	});

	test("where that is gone it is asked for elsewhere, and what has it by now keeps it", () => {
		box.focus();
		undo.focus();
		box.remove();
		leave();
		expect(asked).toBe(1);
		// The notice led to something that took the keyboard, or no notice had it at all.
		undo.focus();
		push.called("Push").focus();
		leave();
		expect([at(), asked]).toEqual(["Push", 1]);
		push.remove();
		leave();
		expect([at(), asked]).toEqual(["nothing", 1]);
	});
});

describe("a button that is greyed out by its own press", () => {
	let older: Part, newer: Part, stage: Part;
	beforeEach(() => {
		older = new Part("button").called(".history-step-btn", "Older");
		newer = new Part("button").called(".history-step-btn", "Newer");
		page.body.add(new Part("div", new Part("button").called("Exit"), older, new Part("input").called("the slider"), newer));
		page.body.add(new Part("div", new Part("button").called("Next change"), (stage = new Part("button").called("Stage change")), new Part("button").called("Open file")));
	});

	test("leaves the keyboard to the other of the pair, at once and at either end, and never to one that is grey too", () => {
		older.focus();
		older.disabled = true;
		expect(at()).toBe("Newer");
		press(" ");
		older.disabled = false;
		expect(at()).toBe("Newer");
		newer.disabled = true;
		expect(at()).toBe("Older");
		older.disabled = true;
		expect(at()).toBe("nothing");
		press("a");
		expect(at()).toBe("the slider");
	});

	test("leaves it to no button that does something else: one press too many, while it works or after, is still for the one that is grey", () => {
		stage.focus();
		stage.disabled = true;
		expect([at(), keyboardIsGreyed(), press(" "), press("Enter"), at()]).toEqual(["nothing", true, true, true, "nothing"]);
		// Tab goes on from there, as ever.
		expect([press("Tab"), at(), keyboardIsGreyed()]).toEqual([true, "Open file", false]);
		// Gone altogether, there is nothing to wait for.
		stage.disabled = false;
		stage.focus();
		stage.disabled = true;
		stage.remove();
		expect([keyboardIsGreyed(), press(" "), at()]).toEqual([false, true, "Open file"]);
	});

	test("has it again when it was grey only while it worked, unless something was done meanwhile", () => {
		stage.focus();
		stage.disabled = true;
		press(" ");
		stage.disabled = false;
		expect(at()).toBe("Stage change");

		stage.disabled = true;
		box.focus();
		stage.disabled = false;
		expect(at()).toBe("textarea");

		// A few words were selected somewhere: to give it the keyboard would let go of them.
		stage.focus();
		stage.disabled = true;
		mouse("pointerdown", head);
		mouse("pointerup", head);
		stage.disabled = false;
		expect(at()).toBe("nothing");
	});
});

test("a key that is held down goes on for the button it was pressed on, and for nothing that has the keyboard since", () => {
	push.focus();
	expect([press("Enter"), press("Enter", { repeat: true })]).toEqual([false, false]);
	// It gave the keyboard to the script, where each repeat would be a new line.
	box.focus();
	expect([holds("Enter"), holds(" "), at()]).toEqual([true, true, "textarea"]);
	expect(press("ArrowDown", { repeat: true })).toBe(false);
	// Pressed anew, it is for the script.
	expect([press("Enter"), press("Enter", { repeat: true })]).toEqual([false, false]);
	// Gone, it leaves the next one alone too.
	push.focus();
	press("Enter");
	push.remove();
	expect([holds("Enter"), at()]).toEqual([true, "nothing"]);
	expect([press("Enter"), at()]).toEqual([true, "button"]);
});

describe("the cross of a filter", () => {
	let filter: Part, label: Part, clear: Part, panel: Part, list: Part;
	beforeEach(() => {
		filter = new Part("input").called("input[type=search]", "the filter");
		label = new Part("button", new Part("span")).called(".docs-tag-active");
		clear = new Part("button");
		clear.textContent = "Clear filter ";
		list = new Part("div", new Part("div").called("[data-row]", "row 1"), new Part("div").called("[data-row]", "row 2"), clear);
		for (const row of list.children) row.tabIndex = 0;
		panel = page.body.add(new Part("div", new Part("div", filter), new Part("div", label), list).called("[data-panel]"));
	});

	test("gives the keyboard to the box of the panel, with what is in it chosen, or to its list where no box is in sight", async () => {
		await click(label.children[0]!, () => label.remove());
		expect([at(), filter.chosen]).toEqual(["the filter", true]);
		filter.shown = false;
		await click(clear, () => clear.remove());
		expect(at()).toBe("row 1");
	});

	test("does the same when it was pressed by a key, and in a list the row that was chosen has the keyboard", async () => {
		filter.shown = false;
		list.children[0]!.tabIndex = -1;
		clear.focus();
		press("Enter");
		mouse("click", clear);
		clear.remove();
		await new Promise((done) => setTimeout(done, 1));
		expect(at()).toBe("row 2");
	});

	test("never goes to the box of another panel, and no other button does the same", async () => {
		filter.remove();
		list.children = [clear];
		page.body.add(new Part("input").called("input[type=search]", "another filter"));
		await click(clear, () => clear.remove());
		expect(at()).toBe("nothing");
		const other = panel.add(new Part("button"));
		[other.textContent, other.label] = ["Clear filter", "Clear search results"];
		panel.add(new Part("input").called("input[type=search]"));
		await click(other, () => other.remove());
		expect(at()).toBe("nothing");
	});
});

test("what goes away because the keyboard left it waits for the end of the click, and without one goes at once", async () => {
	const done: string[] = [];
	afterPress(() => done.push("by a key"));
	expect(done).toEqual(["by a key"]);
	mouse("pointerdown", push);
	afterPress(() => done.push("by the mouse"));
	await new Promise((wait) => setTimeout(wait, 5));
	mouse("pointerup", push);
	// The click comes right behind it, and is still to hit what stood there.
	expect(done).toEqual(["by a key"]);
	mouse("click", push);
	await new Promise((wait) => setTimeout(wait, 1));
	expect(done).toEqual(["by a key", "by the mouse"]);

	// Let go of over a menu of the system, which tells the page nothing: the next key says so.
	mouse("pointerdown", push);
	afterPress(() => done.push("later"));
	press("a");
	await new Promise((wait) => setTimeout(wait, 1));
	expect(done.at(-1)).toBe("later");

	// Something was dragged: the browser takes the press over, and says no more of it than that.
	mouse("pointerdown", push);
	afterPress(() => done.push("after a drag"));
	mouse("pointercancel", push);
	await new Promise((wait) => setTimeout(wait, 1));
	expect(done.at(-1)).toBe("after a drag");
});
