// The keyboard after what had it is gone (ADR 0121): it is brought back at once, to where one was.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ICON } from "../src/view/icons";
import { afterPress, bringKeyboardTo, keepKeyboard, keyboardIsLost, keyboardPlace, leavePart } from "../src/view/keyboardHome";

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
	dataset: Record<string, string> = {};
	#disabled = false;
	constructor(readonly tag: string, ...children: Part[]) {
		this.tabIndex = ["button", "textarea", "input", "select"].includes(tag) ? 0 : -1;
		for (const child of children) this.add(child);
	}
	get tagName() {
		return this.tag.toUpperCase();
	}
	get disabled() {
		return this.#disabled;
	}
	/** As the browser does it: what is greyed out has the keyboard no more. */
	set disabled(is: boolean) {
		this.#disabled = is;
		if (is) this.#lose();
		tell("disabled");
	}
	/** What had the keyboard, or held what had it, gives it to the page. One browser says so, and another does not. */
	#lose() {
		const has = page.activeElement;
		if (!this.contains(has)) return;
		page.activeElement = page.body;
		if (says) has.leave(null);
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
		this.#lose();
		tell();
	}
	get isConnected(): boolean {
		return this === page.body || Boolean(this.parentElement?.isConnected);
	}
	contains(other: Part) {
		for (let at: Part | null = other; at; at = at.parentElement) if (at === this) return true;
		return false;
	}
	matches(selector: string) {
		const each = selector.replaceAll("][tabindex]", "]").split(", ");
		const zero = '[tabindex="0"]';
		return selector.startsWith(":disabled") ? this.disabled : each.includes(this.tag) || each.some((one) => (one.endsWith(zero) ? this.tabIndex === 0 && ["", ...this.names].includes(one.slice(0, -zero.length)) : this.names.includes(one)));
	}
	getClientRects() {
		return this.shown && this.isConnected ? [{}] : [];
	}
	querySelectorAll(selector: string): Part[] {
		return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
	}
	/** How it was asked to take the keyboard. */
	asked: object | undefined;
	focus(how?: object) {
		if (this.disabled) return;
		this.asked = how;
		page.activeElement?.leave?.(this);
		page.activeElement = this;
		for (const run of heard.get("focusin") ?? []) run({ target: this, timeStamp: clock });
	}
	/** The app takes the keyboard away, and gives it to nothing. */
	blur() {
		page.activeElement = page.body;
		this.leave(null);
	}
}

/** Whether the browser says that something lost the keyboard as it went. */
let says = true;
/** Who watches the page: told once what is done now is done, and of an attribute only when that was asked for. */
let watching = new Set<Watch>();
const tell = (attribute?: string) => watching.forEach((each) => (!attribute || each.attributes.includes(attribute)) && queueMicrotask(() => watching.has(each) && each.told([])));
class Watch {
	attributes: string[] = [];
	constructor(readonly told: (changes: object[]) => void) {}
	observe(_on: unknown, { attributeFilter = [] }: { attributeFilter?: string[] }) {
		this.attributes = attributeFilter;
		watching.add(this);
	}
	disconnect() {
		watching.delete(this);
	}
}
let heard = new Map<string, Set<(e: any) => void>>();
const page: any = {
	addEventListener: (type: string, run: (e: any) => void) => void heard.set(type, (heard.get(type) ?? new Set()).add(run)),
	removeEventListener: (type: string, run: (e: any) => void) => void heard.get(type)?.delete(run),
	querySelectorAll: (selector: string) => page.body.querySelectorAll(selector),
};
/** The time that the browser puts on what is pressed, in ms. */
let clock = 0;
/** What the app does is done, and the keyboard was looked for. */
const looked = () => new Promise((done) => setTimeout(done, 5));
const press = (key: string, more = {}) => {
	let stopped = false;
	for (const run of heard.get("keydown") ?? []) run({ key, timeStamp: clock, preventDefault: () => (stopped = true), stopPropagation: () => (kept = true), ...more });
	return stopped;
};
const letGo = (key: string) => heard.get("keyup")?.forEach((run) => run({ key }));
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
	await looked();
};

/** Of one tag, for `instanceof`. */
const only = (tag: string) => ({ [Symbol.hasInstance]: (part: unknown) => part instanceof Part && part.tag === tag });
const PAGE = { document: page, HTMLElement: Part, Element: Part, HTMLButtonElement: only("button"), HTMLInputElement: only("input"), MutationObserver: Watch };
const had = Object.fromEntries(Object.keys(PAGE).map((name) => [name, (globalThis as any)[name]]));
let end = () => {};
/** How often the editor was asked for, and whether the app's process is still to answer. */
let editor = 0, isWorking = false;
let branch: Part, push: Part, box: Part, head: Part, section: Part;
beforeEach(() => {
	Object.assign(globalThis, PAGE);
	heard = new Map();
	watching = new Set();
	[says, editor, isWorking, clock] = [true, 0, false, 0];
	page.body = new Part("body");
	page.activeElement = page.body;
	end = keepKeyboard(() => editor++, () => () => isWorking);
	head = new Part("div", (branch = new Part("button").called("Branch")), (push = new Part("button").called("Push")));
	section = page.body.add(new Part("section", head, (box = new Part("textarea").called("the text"))));
});
afterEach(() => {
	end();
	Object.assign(globalThis, had);
});

describe("the keyboard is not left on nothing", () => {
	test("a button that goes away hands it to its neighbour at once, and what the app gives it to on purpose goes first", async () => {
		push.focus();
		expect(keyboardIsLost()).toBe(false);
		push.remove();
		expect([at(), keyboardIsLost()]).toEqual(["nothing", true]);
		await looked();
		expect([at(), keyboardIsLost()]).toEqual(["Branch", false]);
		// Nothing is scrolled, and after a press of the mouse no frame is drawn round it.
		expect(branch.asked).toEqual({ preventScroll: true });
		const near = head.add(new Part("button"));
		await click(near, () => near.remove());
		expect([at(), branch.asked]).toEqual(["Branch", { preventScroll: true, focusVisible: false }]);

		const cards = page.body.add(new Part("div", new Part("button").called("the first card"), new Part("button").called("the card meant")));
		branch.remove();
		cards.children[1]!.focus();
		await looked();
		expect(at()).toBe("the card meant");
	});

	test("the same where the browser says nothing of it, and where a key comes before anybody could look", async () => {
		says = false;
		push.focus();
		push.remove();
		await looked();
		expect(at()).toBe("Branch");

		// Greyed out, it is told by that alone.
		const pull = head.add(new Part("button").called("Pull"));
		branch.focus();
		branch.disabled = true;
		await looked();
		expect(at()).toBe("Pull");
		branch.remove();
		pull.remove();
		expect([press("c", { ctrlKey: true }), at()]).toEqual([false, "the text"]);
	});

	test("what the app takes it from without giving it on has it again, and Tab at the end of the page may leave it", async () => {
		// A box that hands over its number with Enter.
		box.focus();
		press("Enter");
		box.blur();
		expect(at()).toBe("nothing");
		await looked();
		expect([at(), press("Enter")]).toEqual(["the text", false]);
		letGo("Enter");

		// Out of the page, and in again at its other end.
		expect(press("Tab")).toBe(false);
		box.blur();
		await looked();
		expect([at(), keyboardIsLost(), press("Tab"), at()]).toEqual(["nothing", false, false, "nothing"]);
		letGo("Tab");
		// Only that one press leaves it, and only what is there still.
		box.focus();
		press("Tab");
		letGo("Tab");
		box.blur();
		await looked();
		expect(at()).toBe("the text");
		press("Tab");
		box.remove();
		await looked();
		expect(at()).toBe("Branch");
	});

	test("in a list to which others came above, it is the row that stood next, and a heading only where no row is left", async () => {
		const rowOf = (name: string) => Object.assign(new Part("div").called("[data-row]", name), { dataset: { row: name }, tabIndex: 0 });
		const rows = ["AGENTS.md", "Weekly.ssl", "Depths.ssl", "Before the thaw"].map(rowOf);
		const heading = (name: string) => new Part("div", new Part("button").called(name));
		const list = page.body.add(new Part("div", heading("Changes"), ...rows.slice(0, 3), heading("Stashes"), rows[3]!));
		// Staged, it stands under a heading of its own above all others.
		const stage = (row: Part) => {
			const staged = heading(`Staged ${row.dataset.row}`);
			row.remove();
			list.add(staged);
			list.children = [staged, ...list.children.filter((each: Part) => each !== staged)];
		};
		rows[1]!.focus();
		stage(rows[1]!);
		await looked();
		expect(at()).toBe("Depths.ssl");
		// Over a heading to the next row, and with none behind it to the one before, however far down that is by now.
		stage(rows[2]!);
		await looked();
		expect(at()).toBe("Before the thaw");
		rows[3]!.remove();
		await looked();
		expect(at()).toBe("AGENTS.md");
		stage(rows[0]!);
		await looked();
		expect(at()).toBe("Stashes");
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

	test("words that were selected elsewhere since are left alone", async () => {
		push.focus();
		mouse("pointerdown", head);
		push.remove();
		mouse("pointerup", head);
		await looked();
		press("a");
		expect(at()).toBe("nothing");
		// It went just before that, and nobody had looked yet.
		branch.focus();
		branch.remove();
		mouse("pointerdown", head);
		mouse("pointerup", head);
		await looked();
		expect(at()).toBe("nothing");
	});

	test("a whole row that goes away leaves it to what is around the row, and what is hidden there is passed over", async () => {
		push.focus();
		head.remove();
		await looked();
		expect(at()).toBe("the text");

		section.add(new Part("div", (branch = new Part("button")), new Part("button").called("shown"), (push = new Part("button"))));
		branch.shown = false;
		push.focus();
		push.remove();
		await looked();
		expect(at()).toBe("shown");
	});

	test("it never comes to a button that throws something away, nor to a list in which a letter chooses", async () => {
		const row = (name: string) => {
			const [open, drop] = [new Part("button").called(name), new Part("button").called(`Remove ${name}`)];
			drop.textContent = ICON.close;
			return new Part("div", new Part("select").called("a list"), drop, open);
		};
		const rows = page.body.add(new Part("div", row("sGauge"), row("sWell"), row("sBank")));
		rows.children[1]!.children[1]!.focus();
		rows.children[1]!.remove();
		await looked();
		expect(at()).toBe("sBank");
		// "Stop" is as red as "Delete", and has another graphic.
		const stop = new Part("button").called(".danger");
		page.body.add(new Part("div", stop, push, new Part("button").called("Run")));
		push.focus();
		push.remove();
		await looked();
		expect(at()).toBe("Run");
		page.activeElement.remove();
		await looked();
		expect(at()).toBe("sGauge");
		// Whatever it is called, it is known by its graphic.
		for (const graphic of ["close", "trash", "discard", "clear-all"] as const) {
			const [gone, throws] = [new Part("button"), new Part("button").called(graphic)];
			throws.textContent = ICON[graphic];
			page.body.add(new Part("div", gone, throws, new Part("button").called("Open")));
			gone.focus();
			gone.remove();
			await looked();
			expect([graphic, at()]).toEqual([graphic, "Open"]);
		}
	});

	test("what is drawn anew has it again, and a press of it is meant", async () => {
		const card = (...names: string[]) => new Part("div", ...names.map((name) => Object.assign(new Part("button").called(name), { textContent: name })));
		const cards = page.body.add(new Part("div", card("Up", "Down"), card("Edit", "Copy")));
		cards.children[1]!.children[1]!.focus();
		const copy = page.activeElement;
		cards.children.at(-1)!.remove();
		cards.add(card("Edit", "Copy"));
		await looked();
		expect([at(), page.activeElement === copy]).toEqual(["Copy", false]);
		press("Enter");
		cards.children.at(-1)!.remove();
		cards.add(card("Edit", "Copy"));
		await looked();
		expect([at(), press("Enter")]).toEqual(["Copy", false]);

		// A row is known by its key, also where others came above it.
		const lines = (...names: string[]) => names.map((name) => Object.assign(new Part("div").called("[data-row]", name), { dataset: { row: name }, tabIndex: 0 }));
		const list = page.body.add(new Part("div", new Part("div", ...lines("Depths.ssl", "Weekly.ssl"))));
		list.children[0]!.children[1]!.focus();
		list.children[0]!.remove();
		list.add(new Part("div", ...lines("Banks.ssl", "Bores.ssl", "Depths.ssl", "Weekly.ssl")));
		await looked();
		expect(at()).toBe("Weekly.ssl");
	});

	test("a part names its place for the keyboard, and so does what goes away: nothing that stands nearer has it then", async () => {
		section.dataset.keyboardHome = "the text";
		push.focus();
		push.remove();
		await looked();
		expect(at()).toBe("the text");

		// So it is where another button took the very place, and where the button that is gone named it.
		section.children.splice(0, 1, Object.assign(new Part("div", new Part("button").called("Pull"), new Part("button").called("Fold")), { parentElement: section }));
		const fold = section.children[0]!.children[1]!;
		fold.focus();
		fold.remove();
		section.children[0]!.add(Object.assign(new Part("button").called("Open"), { textContent: "Open" }));
		await looked();
		expect(at()).toBe("the text");
		const open = section.children[0]!.children[1]!;
		// A list to choose from too, once it is there: while the button was grey it was not.
		open.dataset.keyboardHome = "the models";
		open.focus();
		open.disabled = true;
		await looked();
		expect(at()).toBe("the text");
		section.children[0]!.add(new Part("select").called("the models"));
		open.remove();
		await looked();
		expect(at()).toBe("the models");

		const bar = section.add(new Part("div", new Part("button").called("Step"), new Part("button").called("Stop")));
		bar.dataset.keyboardHome = "Run";
		page.body.add(new Part("button").called("Run", "another Run"));
		section.called("form").add(new Part("div", new Part("button").called("a choice"), new Part("button").called("Run")));
		bar.children[1]!.focus();
		bar.remove();
		await looked();
		expect(at()).toBe("Run");
	});

	test("a box that a click beside everything closes was left, and not lost: the next letter goes nowhere", async () => {
		// A table's cell: it is there only while it is written in, and there are buttons beside it.
		box.focus();
		mouse("pointerdown", page.body);
		page.activeElement = page.body;
		box.leave(null);
		box.remove();
		mouse("pointerup", page.body);
		await looked();
		expect(keyboardIsLost()).toBe(false);
		press("Q");
		expect(at()).toBe("nothing");
		// A button that is pressed has the keyboard first, and loses it as its work is done. Some do it as the mouse goes down.
		await click(push, () => push.remove());
		expect(at()).toBe("Branch");
		push = head.add(new Part("button"));
		mouse("pointerdown", push);
		push.focus();
		push.remove();
		mouse("pointerup", push);
		await looked();
		expect(at()).toBe("Branch");
	});

	test("a click beside everything is no loss: the element is there, and nothing jumps back to it", async () => {
		push.focus();
		mouse("pointerdown", page.body);
		push.blur();
		mouse("pointerup", page.body);
		await looked();
		expect(keyboardIsLost()).toBe(false);
		press("ArrowDown");
		expect(at()).toBe("nothing");
		// And what has the keyboard keeps it.
		box.focus();
		branch.remove();
		await looked();
		press("a");
		expect(at()).toBe("the text");
	});
});

describe("Enter and the blank are for what they were pressed on", () => {
	test("one press more, meant for the button that is gone, presses nothing, and the one after it is a press as any other", async () => {
		push.focus();
		expect(press("Enter")).toBe(false);
		push.remove();
		await looked();
		expect([press("Enter"), at()]).toEqual([true, "Branch"]);
		expect(press("Enter")).toBe(false);
		// Too quick for anybody to look: the same.
		branch.remove();
		expect([press(" "), at()]).toEqual([true, "the text"]);
		// The app gave the keyboard to something that was there before: it is not what was meant either.
		const row = page.body.add(new Part("button").called("a row"));
		push = head.add(new Part("button"));
		push.focus();
		press("Enter");
		push.remove();
		row.focus();
		await looked();
		expect([at(), press("Enter"), press("Enter")]).toEqual(["a row", true, false]);
	});

	test("anything else that is done in between ends that, and a script or a dialog that was opened takes it at once", async () => {
		const script = page.body.add(new Part("textarea").called(".inputarea", "the script"));
		push.focus();
		press("Enter");
		push.remove();
		await looked();
		press("ArrowDown");
		expect(press("Enter")).toBe(false);

		// What it opened is what the next one is for.
		press("Enter");
		branch.remove();
		page.body.add(new Part("div", new Part("button").called("OK")).called("[role=dialog]")).children[0]!.focus();
		await looked();
		expect([at(), press("Enter")]).toEqual(["OK", false]);

		// One went on into the script: there it is a new line.
		page.activeElement.remove();
		script.focus();
		expect([press("Enter"), press(" ")]).toEqual([false, false]);
		// The same where one is back in it once the dialog is done with.
		const dialog = page.body.add(new Part("div", new Part("button").called("Save")).called("[role=dialog]"));
		dialog.children[0]!.focus();
		press("Enter");
		dialog.remove();
		await looked();
		expect([at(), press("Enter")]).toEqual(["the script", false]);
	});

	test("a button that leads somewhere is pressed once, and nothing there takes the second press but a box that was opened for it", async () => {
		// A tab leads into its table, where the blank would write over the first cell. What it leads to may be new.
		const [tab, cell] = [page.body.add(new Part("button").called("the tab")), new Part("td").called("the cell")];
		tab.focus();
		press(" ");
		page.body.add(new Part("table", cell));
		cell.focus();
		expect([press(" "), press(" ")]).toEqual([true, false]);
		// Enter opens the cell, with a box in it, and a second one goes on from there to the next cell and opens that.
		const next = page.body.add(new Part("td").called("the next cell"));
		press("Enter");
		const inCell = cell.add(new Part("textarea"));
		inCell.focus();
		expect(press("Enter")).toBe(false);
		inCell.remove();
		next.focus();
		expect(press("Enter")).toBe(false);
		// In a form of its panel it is the same. A press in it that leads to another panel is for nothing there.
		for (const [there, isLost] of [[new Part("button").called("a result"), false], [undefined, true]] as const) {
			const search = page.body.add(new Part("div", new Part("form", new Part("textarea")), ...(there ? [there] : [])).called("[data-panel]"));
			search.children[0]!.children[0]!.focus();
			press("Enter");
			(there ?? push).focus();
			expect(press("Enter")).toBe(isLost);
		}
		press("Tab");
		// The box that was there before is not opened for it: there Enter takes a folder, and a blank is a letter.
		for (const key of ["Enter", " "]) {
			press("Tab");
			push.focus();
			press(key);
			box.focus();
			expect([press(key), press(key)]).toEqual([true, false]);
		}
		// With Ctrl it is another command: "Undo last commit" in the palette leads to the message, and Ctrl+Enter commits it.
		push.focus();
		press("Enter");
		box.focus();
		expect(press("Enter", { ctrlKey: true })).toBe(false);
		expect(press("Enter", { ctrlKey: true, repeat: true })).toBe(false);
		// Back where it was pressed, it is for that again.
		press("Tab");
		push.focus();
		press("Enter");
		box.focus();
		push.focus();
		expect(press("Enter")).toBe(false);
	});

	test("Enter is not lost where it only opens: in the cell or on the row that one was led to, and back at the row one came from", async () => {
		const [cell, row] = [page.body.add(new Part("td").called("the cell")), page.body.add(new Part("div").called("[data-row]:not(.palette-item)", "the row"))];
		// "Go to file" by a few letters, and the table has the keyboard: it is opened with the next Enter, and the blank would write over it.
		const choose = async (key: string, to: Part) => {
			box.focus();
			const list = page.body.add(new Part("div", new Part("input")).called("[role=dialog]"));
			list.children[0]!.focus();
			press("w");
			press("Enter");
			list.remove();
			to.focus();
			await looked();
			return press(key);
		};
		expect([await choose("Enter", cell), await choose(" ", cell), await choose("Enter", row), await choose(" ", row)]).toEqual([false, true, false, true]);
		// A menu of the row is chosen from: one is back at the row, although nobody but the rule leads there.
		press("Tab");
		row.focus();
		const menu = page.body.add(new Part("div", new Part("button").called("Copy path")).called("[role=menu]"));
		menu.children[0]!.focus();
		press("Enter");
		menu.remove();
		await looked();
		expect([at(), press("Enter")]).toEqual(["the row", false]);
		// The row that takes the place of one that is gone is nothing that one went to, also where its list leads there itself.
		for (const itself of [false, true]) {
			const next = Object.assign(new Part("div").called("[data-row]:not(.palette-item)", "the next row"), { tabIndex: 0 });
			const gone = new Part("div", new Part("button").called("Stage"));
			const list = page.body.add(new Part("div", gone, next));
			press("Tab");
			gone.children[0]!.focus();
			press("Enter");
			gone.remove();
			if (itself) next.focus();
			await looked();
			expect([at(), press("Enter"), press("Enter")]).toEqual(["the next row", true, false]);
			list.remove();
		}
	});

	test("back in the box one was writing in, the next word and a new line are typed, and only an Enter that sends is held back", async () => {
		const words = page.body.add(new Part("div", new Part("textarea")).called("[data-panel]")).children[0]!;
		const command = async (key: string) => {
			words.focus();
			press("w");
			const list = page.body.add(new Part("div", new Part("input")).called("[role=dialog]"));
			list.children[0]!.focus();
			press("z");
			press("Enter");
			list.remove();
			words.focus();
			await looked();
			return press(key);
		};
		words.called("textarea:not([enterkeyhint=send])");
		expect([await command(" "), await command("Enter")]).toEqual([false, false]);
		// Enter sends a question, which may not be finished: a slip on the command would send it. The space before the next word is typed.
		words.called();
		expect([await command(" "), await command("Enter"), press("Enter")]).toEqual([false, true, false]);
		// Where a button leads into a box, the same key once more is held back, and Enter there is no new line of what one was writing.
		words.called("textarea:not([enterkeyhint=send])");
		press("Tab");
		push.focus();
		press("Enter");
		words.focus();
		expect([press("Enter"), press("Enter")]).toEqual([true, false]);
		// Where the rule alone led into it, the space is typed as well.
		press("Tab");
		push.focus();
		press("Enter");
		push.remove();
		branch.remove();
		await looked();
		expect([at(), press(" ")]).toEqual(["the text", false]);
	});

	test("in a script that only the rule led to, the second Enter writes no line", async () => {
		box.called(".native-edit-context, .inputarea, .cm-content, .xterm-helper-textarea", ".inputarea", "the script");
		branch.remove();
		push.focus();
		press("Enter");
		push.remove();
		await looked();
		expect([at(), press("Enter"), press("Enter")]).toEqual(["the script", true, false]);
	});

	test("a list that a button opened is done with once something is chosen in it: the second press does not open it again", async () => {
		push.focus();
		press("Enter");
		const list = page.body.add(new Part("div", new Part("textarea").called("the filter")).called("[role=dialog]"));
		list.children[0]!.focus();
		for (const letter of "snow") press(letter);
		expect(press("Enter")).toBe(false);
		list.remove();
		await looked();
		expect([at(), press("Enter"), press("Enter")]).toEqual(["Push", true, false]);
	});

	test("whoever has seen for a while what has the keyboard means that, and after the mouse the first press counts", async () => {
		const after = async (ms: number) => {
			const near = head.add(new Part("button"));
			near.focus();
			press("Enter");
			// Its work took long: only from then on it can be seen.
			clock += 60_000;
			near.remove();
			await looked();
			clock += ms;
			return press("Enter");
		};
		expect([await after(1000), await after(1001)]).toEqual([true, false]);
		const near = head.add(new Part("button"));
		await click(near, () => near.remove());
		expect([at(), press("Enter")]).toEqual(["Push", false]);
	});

	test("a box beside the button that is gone gets no press that was meant for that button, and the mouse means none", async () => {
		branch.remove();
		push.focus();
		press("Enter");
		push.remove();
		await looked();
		expect([at(), press("Enter"), press("Enter")]).toEqual(["the text", true, false]);

		push = head.add(new Part("button"));
		await click(push, () => push.remove());
		expect([at(), press("Enter")]).toEqual(["the text", false]);

		// It went by itself, just before it was pressed.
		push = head.add(new Part("button"));
		push.focus();
		press("Shift");
		press("ArrowLeft");
		push.remove();
		await looked();
		expect([at(), press("Enter")]).toEqual(["the text", true]);
	});

	test("a key that is held down goes on for the button it was pressed on, and for nothing that has the keyboard since", async () => {
		push.focus();
		expect([press("Enter"), press("Enter", { repeat: true })]).toEqual([false, false]);
		// It gave the keyboard to the script, where each repeat would be a new line.
		box.focus();
		expect([holds("Enter"), holds(" "), at()]).toEqual([true, true, "the text"]);
		expect(press("ArrowDown", { repeat: true })).toBe(false);
		// Pressed anew, it is for the script.
		expect([press("Enter"), press("Enter", { repeat: true })]).toEqual([false, false]);
		// Gone, it leaves the next one alone too.
		push.focus();
		press("Enter");
		push.remove();
		await looked();
		expect([holds("Enter"), at()]).toEqual([true, "Branch"]);
		expect([press("Enter"), at()]).toEqual([true, "Branch"]);
	});

	test("in fast typing the blank is let go of after Enter went down, and Enter goes on", () => {
		box.focus();
		press(" ");
		press("Enter");
		letGo(" ");
		expect([holds("Enter"), holds("Enter")]).toEqual([false, false]);
		// Let go of itself, and held again by a press that nobody saw, it is for nothing.
		letGo("Enter");
		expect([holds("Enter"), at()]).toEqual([true, "the text"]);
	});
});

describe("a part of the window that is gone gives the keyboard back to where one was before", () => {
	let notice: Part, undo: Part, cross: Part;
	beforeEach(() => {
		notice = new Part("div", (undo = new Part("button").called("Undo there too")), (cross = new Part("button").called("Dismiss")));
		notice.called(".toasts:not(.notice-list) > *");
		page.body.add(new Part("div", notice).called(".toasts"));
	});

	test("a notice, by its cross or in time, however many of its buttons had it since", async () => {
		box.focus();
		cross.focus();
		undo.focus();
		notice.remove();
		await looked();
		expect([at(), editor]).toEqual(["the text", 0]);
		// Nor to the button that opened a panel, in the bar at the side of the window.
		// The status bar and the menu bar open things as well.
		for (const name of ["nav.activity", ".statusbar", ".menubar"]) {
			const bar = page.body.add(new Part("nav", new Part("button").called("Agent")).called(name));
			const panel = page.body.add(new Part("div", new Part("textarea")).called("[data-panel]"));
			bar.children[0]!.focus();
			panel.children[0]!.focus();
			panel.remove();
			await looked();
			expect([name, at(), editor]).toEqual([name, "the text", 0]);
		}
	});

	test("a menu in a dialog, to the dialog, and with both gone to where one was before it, or to the editor where that is gone too", async () => {
		const [menu, dialog] = [new Part("div", new Part("button").called("an entry")).called("[role=menu]"), new Part("div", new Part("button").called("More"), new Part("button").called("Save")).called("[role=dialog]")];
		push.focus();
		page.body.add(dialog).children[0]!.focus();
		page.body.add(menu).children[0]!.focus();
		menu.remove();
		await looked();
		expect(at()).toBe("More");
		page.body.add(menu).children[0]!.focus();
		for (const each of [menu, dialog]) each.remove();
		await looked();
		expect([at(), editor]).toEqual(["Push", 0]);
		page.body.add(dialog).children[0]!.focus();
		for (const each of [dialog, push]) each.remove();
		await looked();
		expect([at(), editor]).toEqual(["nothing", 1]);
	});

	test("a panel in which nothing is left, and a dialog beside which one pressed, do the same, and no other part is gone to", async () => {
		box.focus();
		const panel = page.body.add(new Part("div", new Part("button").called("the last one")).called("[data-panel]"));
		page.body.add(new Part("button").called("beside the panel"));
		panel.children[0]!.focus();
		panel.children[0]!.remove();
		await looked();
		expect([at(), editor]).toEqual(["the text", 0]);

		const dialog = page.body.add(new Part("div", new Part("button").called("Cancel")).called("[role=dialog]"));
		dialog.children[0]!.focus();
		mouse("pointerdown", page.body);
		page.activeElement = page.body;
		dialog.children[0]!.leave(null);
		dialog.remove();
		mouse("pointerup", page.body);
		await looked();
		expect([at(), editor]).toEqual(["the text", 0]);
	});

	test("a file that was drawn anew meanwhile is gone back to as what is in front, and not past it to where one was before it", async () => {
		const files = page.body.add(new Part("div", new Part("button").called("the files")).called("[data-panel]"));
		const [file, tabs] = [new Part("div", new Part("textarea").called("the script")).called(".editor-sheet"), new Part("div", new Part("button").called("the cross")).called(".tabs-row")];
		files.children[0]!.focus();
		page.body.add(file).children[0]!.focus();
		page.body.add(tabs).children[0]!.focus();
		for (const each of [file, tabs]) each.remove();
		await looked();
		expect([at(), editor]).toEqual(["nothing", 1]);
		// Closed itself, and nothing else beside it, it leads to where one was before.
		files.children[0]!.focus();
		page.body.add(file).children[0]!.focus();
		file.remove();
		await looked();
		expect([at(), editor]).toEqual(["the files", 1]);
	});

	test("its button may give it back first: what it leads to takes the keyboard from there, and nobody else's is touched", async () => {
		box.focus();
		undo.focus();
		leavePart(".toasts");
		expect([at(), editor]).toEqual(["the text", 0]);
		// It is in no notice: it stays.
		push.focus();
		leavePart(".toasts");
		expect(at()).toBe("Push");
		undo.focus();
		section.remove();
		leavePart(".toasts");
		expect(editor).toBe(1);
	});

	test("a dialog brings it back to a place: to the button it was opened from, or to its row where the button shows no more", () => {
		const list = page.body.add(new Part("div", new Part("div", push).called("[data-row]", "the row"), new Part("div").called("[data-row]", "the next row")));
		const [row, next] = list.children as [Part, Part];
		[row.dataset.row, next.dataset.row] = ["Weekly.ssl", "Depths.ssl"];
		const place = keyboardPlace(push as any);
		expect([bringKeyboardTo(place), at()]).toEqual([true, "Push"]);
		push.shown = false;
		expect([bringKeyboardTo(place), at()]).toEqual([true, "the row"]);
		row.remove();
		expect([bringKeyboardTo(place), at()]).toEqual([true, "the next row"]);
	});
});

describe("a button that is greyed out by its own press", () => {
	let older: Part, newer: Part, stage: Part;
	beforeEach(() => {
		older = new Part("button").called("[data-steps]", "Older");
		newer = new Part("button").called("[data-steps]", "Newer");
		page.body.add(new Part("div", new Part("button").called("Exit"), older, new Part("input").called("the slider"), newer));
		page.body.add(new Part("div", new Part("button").called("Next change"), (stage = new Part("button").called("Stage change")), new Part("button").called("Open file")));
	});

	test("leaves the keyboard to the other of the pair, at either end, and one press too many does not go back", async () => {
		older.focus();
		press("Enter");
		older.disabled = true;
		await looked();
		expect([at(), press("Enter"), press("Enter")]).toEqual(["Newer", true, false]);
		older.disabled = false;
		await looked();
		expect(at()).toBe("Newer");
		newer.disabled = true;
		await looked();
		expect(at()).toBe("Older");
		// Never to one that is grey too.
		older.disabled = true;
		await looked();
		expect(at()).toBe("the slider");
	});

	test("one press too many, while it works or after, is still for the one that is grey", async () => {
		stage.focus();
		press("Enter");
		stage.disabled = isWorking = true;
		await looked();
		expect([at(), press(" "), press("Enter"), press("Enter"), at()]).toEqual(["Open file", true, true, true, "Open file"]);
		// It has nothing more to do: one press may have been on its way.
		isWorking = false;
		expect([press("Enter"), press("Enter")]).toEqual([true, false]);
	});

	test("has it again when it was grey only while it worked, unless something was done meanwhile", async () => {
		stage.focus();
		press(" ");
		stage.disabled = true;
		await looked();
		stage.disabled = false;
		await looked();
		expect(at()).toBe("Stage change");
		// So quickly that nobody saw it.
		stage.disabled = true;
		stage.disabled = false;
		await looked();
		expect(at()).toBe("Stage change");
		// It goes away with its work after all.
		stage.disabled = true;
		await looked();
		stage.remove();
		await looked();
		expect(at()).toBe("Open file");
		// Or it is drawn anew with what it changed.
		const bar = page.body.add(new Part("div", (stage = Object.assign(new Part("button").called("Keep"), { textContent: "Keep" })), new Part("button").called("See it")));
		stage.focus();
		stage.disabled = true;
		await looked();
		expect(at()).toBe("See it");
		bar.children[0] = Object.assign(new Part("button").called("Keep"), { textContent: "Keep", parentElement: bar });
		stage.parentElement = null;
		tell();
		await looked();
		expect(at()).toBe("Keep");

		push.focus();
		push.disabled = true;
		await looked();
		box.focus();
		push.disabled = false;
		await looked();
		expect(at()).toBe("the text");

		// The arrows went on from where it was brought to, and that may have no keyboard of its own to give.
		push.focus();
		push.disabled = true;
		await looked();
		press("ArrowDown");
		push.disabled = false;
		await looked();
		expect(at()).toBe("Branch");
	});
});

describe("the cross of a filter", () => {
	let filter: Part, label: Part, clear: Part, panel: Part, list: Part;
	beforeEach(() => {
		filter = new Part("input").called("input[type=search]", "the filter");
		label = new Part("button", new Part("span")).called(".docs-tag-active");
		clear = new Part("button").called("[data-clears-filter]");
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
		await looked();
		expect(at()).toBe("row 2");
	});

	test("never goes to the box of another panel, and no other button does the same", async () => {
		filter.remove();
		list.children = [clear];
		page.body.add(new Part("input").called("input[type=search]", "another filter"));
		const other = panel.add(new Part("button").called("another button"));
		await click(clear, () => clear.remove());
		expect(at()).toBe("another button");
		panel.children[0]!.add(new Part("input").called("input[type=search]", "the filter"));
		panel.add(new Part("button").called("Search"));
		await click(other, () => other.remove());
		expect(at()).toBe("Search");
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
	await looked();
	expect(done).toEqual(["by a key", "by the mouse"]);

	// Let go of over a menu of the system, which tells the page nothing: the next key says so.
	mouse("pointerdown", push);
	afterPress(() => done.push("later"));
	press("a");
	await looked();
	expect(done.at(-1)).toBe("later");

	// Something was dragged: the browser takes the press over, and says no more of it than that.
	mouse("pointerdown", push);
	afterPress(() => done.push("after a drag"));
	mouse("pointercancel", push);
	await looked();
	expect(done.at(-1)).toBe("after a drag");
});
