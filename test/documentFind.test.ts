// The document's find box (ADR 0032: the keys are those of VS Code), with only as much of a page as the box asks for.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { closeSearchPanel, getSearchQuery, openSearchPanel, search, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { asTyped, findsOverLines, wasTyped } from "../src/view/editor/cmFindOverLines";
import { cmFindPanel, matchCount, openFind } from "../src/view/editor/cmFindPanel";
import { readOnlyModeFacet } from "../src/view/editor/cmFlow";

class El {
	name = "";
	value = "";
	hidden = false;
	disabled = false;
	textContent = "";
	children: El[] = [];
	listeners: Record<string, ((e: any) => void)[]> = {};
	classList = { toggle() {} };
	constructor(readonly tag: string) {}
	get firstElementChild() {
		return this.children[0];
	}
	/** Not in a row that is put away. */
	get offsetParent(): El | null {
		return this.hidden || this.within?.hidden ? null : this;
	}
	within?: El;
	setAttribute() {}
	matches(selector: string) {
		return selector === ":disabled" && this.disabled;
	}
	append(...els: El[]) {
		for (const el of els) (el.within = this), this.children.push(el);
	}
	addEventListener(name: string, run: (e: any) => void) {
		(this.listeners[name] ??= []).push(run);
	}
	select() {
		page.activeElement = this;
	}
	all(): El[] {
		return this.children.flatMap((el) => [el, ...el.all()]);
	}
	querySelectorAll() {
		return this.all().filter((el) => el.tag === "textarea" || el.tag === "button");
	}
}
const page: { activeElement: El | null; createElement: (tag: string) => El } = { activeElement: null, createElement: (tag) => new El(tag) };
let before: unknown;
beforeAll(() => {
	before = (globalThis as any).document;
	(globalThis as any).document = page;
});
afterAll(() => void ((globalThis as any).document = before));

const text = "one price, two prices, three prices";
const open = () => {
	const view: any = {
		state: EditorState.create({ doc: text, extensions: [search()] }),
		plugin: () => null,
		dispatch: (...specs: any[]) => (view.state = view.state.update(...specs).state),
		dom: { querySelector: (selector: string) => bar.all().find((el) => el.name && selector.includes(`'${el.name}'`)) ?? null },
	};
	view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "price", replace: "cost" })) });
	const panel = cmFindPanel(view);
	const bar = panel.dom as unknown as El;
	const at = (name: string) => bar.all().find((el) => el.name === name)!;
	const press = (key: string, target: El, more: object = {}) => {
		let taken = false;
		for (const run of bar.listeners.keydown!) run({ key, target, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault: () => (taken = true), ...more });
		return taken;
	};
	view.panel = panel;
	return { view, bar, at, press };
};

describe("the find box of a document", () => {
	test("Ctrl+H from the text begins with what to find, and from there goes to what to put in its place", () => {
		const { view, at } = open();
		view.state = EditorState.create({ doc: text });
		page.activeElement = null;
		openFind(view, true);
		expect(page.activeElement).toBeNull();
		page.activeElement = at("replace");
		openFind(view, true);
		expect(page.activeElement).toBe(at("replace"));
		page.activeElement = at("search");
		openFind(view, false);
		expect(page.activeElement).toBe(at("search"));
		openFind(view, true);
		expect(page.activeElement).toBe(at("replace"));
	});

	test("Tab stays in the box: past its last button comes what to find, and not the text with a match selected in it", () => {
		const { bar, at, press } = open();
		const stops = bar.querySelectorAll();
		const last = stops.at(-1)!;
		expect(last.textContent).toBe("Replace all");
		// The row with it is put away first: the button that closes the box is the last then.
		const close = stops.at(-4)!;
		page.activeElement = close;
		expect(press("Tab", close)).toBe(true);
		expect(page.activeElement).toBe(at("search"));
		last.within!.hidden = false;
		page.activeElement = close;
		expect(press("Tab", close)).toBe(false);
		expect(press("Tab", last)).toBe(true);
		expect(page.activeElement).toBe(at("search"));
		expect(press("Tab", last, { shiftKey: true })).toBe(false);
	});

	test("once the last match is replaced with the mouse the keyboard is in the text, for Ctrl+Z to take it back", () => {
		const { view, bar } = open();
		const [one, all] = ["Replace", "Replace all"].map((name) => bar.all().find((el) => el.tag === "button" && el.textContent === name)!) as [El, El];
		let went = 0;
		view.focus = () => went++;
		// What the box is told of a change, as the editor does it.
		const { dispatch } = view;
		const panel = view.panel;
		view.dispatch = (...specs: any[]) => {
			const { state: startState } = view;
			const tr = view.state.update(...specs);
			dispatch(...specs);
			panel.update({ transactions: [tr], docChanged: tr.docChanged, selectionSet: Boolean(tr.selection), startState, state: view.state, changes: tr.changes });
		};
		const click = (button: El) => button.listeners.click!.forEach((run) => run({}));
		click(one);
		expect([went, one.disabled]).toEqual([0, false]);
		click(all);
		expect([went, all.disabled, view.state.doc.toString()]).toEqual([1, true, text.replaceAll("price", "cost")]);
	});

	test("what is typed is found at once, and the whole word is scrolled to, not its first letter", () => {
		const { view, at } = open();
		const shown: [number, number][] = [];
		const dispatch = view.dispatch;
		view.dispatch = (...specs: any[]) => {
			for (const effect of specs.flatMap((spec) => spec.effects ?? [])) if (effect.value?.range) shown.push([effect.value.range.from, effect.value.range.to]);
			dispatch(...specs);
		};
		at("search").value = "prices";
		for (const run of at("search").listeners.input!) run({ target: at("search") });
		const from = text.indexOf("prices");
		expect(shown).toEqual([[from, from + "prices".length]]);
		expect(view.state.selection.main).toMatchObject({ from, to: from + "prices".length });
	});

	test("two lines pasted into the box are looked for as two lines, and the box shows them", () => {
		const { view, at } = open();
		view.state = EditorState.create({ doc: "- one\n- two\n- three", extensions: [search()] });
		const box = at("search") as El & { rows: number };
		expect([box.tag, box.rows]).toEqual(["textarea", 1]);
		box.value = "one\n- two";
		for (const run of box.listeners.input!) run({ target: box });
		expect(box.rows).toBe(2);
		expect(view.state.selection.main).toMatchObject({ from: 2, to: 11 });
	});

	test("in the reading view a blank is also the end of a wrapped line, and the bar keeps what was typed and which switches were pressed", () => {
		const { view, at, bar } = open();
		const doc = "The staff (cm) is\n  read at noon.\n\n> A well is\n> dipped at noontide";
		const inView = (read: boolean) => (view.state = EditorState.create({ doc, extensions: [search({ literal: true }), readOnlyModeFacet.of(read), findsOverLines] }));
		const box = at("search");
		const [caseBtn, wordBtn, regexBtn] = ["Aa", "ab", ".*"].map((name) => bar.all().find((el) => el.textContent === name)! as any);
		const all = (words: string) => {
			box.value = words;
			for (const run of box.listeners.input!) run({ target: box });
			const found: string[] = [];
			const cursor = getSearchQuery(view.state).getCursor(view.state);
			for (let next = cursor.next(); !next.done; next = cursor.next()) found.push(doc.slice(next.value.from, next.value.to));
			return found;
		};
		inView(true);
		expect(all("(cm) IS read")).toEqual(["(cm) is\n  read"]);
		expect(all("well is dipped")).toEqual(["well is\n> dipped"]);
		expect(all("noon. A well")).toEqual([]);
		expect(all("at noon")).toEqual(["at noon", "at noon"]);
		wordBtn.listeners.click[0]();
		expect(all("is read at noon")).toEqual(["is\n  read at noon"]);
		expect(all("at noon")).toEqual(["at noon"]);
		expect(all("aff (cm)")).toEqual([]);
		caseBtn.listeners.click[0]();
		expect(all("a well")).toEqual([]);
		expect([caseBtn, wordBtn, regexBtn].map((each) => each.ariaPressed)).toEqual(["true", "true", "false"]);
		// A pattern is looked for as it was written.
		wordBtn.listeners.click[0]();
		regexBtn.listeners.click[0]();
		expect(all("is read")).toEqual([]);
		expect(all("is\\s+read")).toEqual(["is\n  read"]);
		regexBtn.listeners.click[0]();
		inView(false);
		expect(all("(cm) is read")).toEqual([]);
	});

	test("what is chosen over the end of a line is looked for as the reading view shows it, and with no switch that nobody pressed", () => {
		const view: any = {
			state: EditorState.create({ doc: "- The staff is\n  read (at noon)\n- The staff is read", extensions: [search({ literal: true }), readOnlyModeFacet.of(true), findsOverLines] }),
			plugin: () => null,
			dispatch: (...specs: any[]) => (view.state = view.state.update(...specs).state),
		};
		const count = () => matchCount(view.state, getSearchQuery(view.state)).of;
		view.dispatch({ effects: setSearchQuery.of(wasTyped(new SearchQuery({ search: "the staff", literal: true }))) });
		expect(getSearchQuery(view.state).regexp).toBe(true);
		view.dispatch({ selection: { anchor: 6, head: 21 } });
		openSearchPanel(view);
		expect(asTyped(getSearchQuery(view.state))).toMatchObject({ search: "staff is read", regexp: false, wholeWord: false });
		expect(count()).toBe(2);
		view.dispatch({ selection: { anchor: 22, head: 27 } });
		closeSearchPanel(view);
		openSearchPanel(view);
		expect(asTyped(getSearchQuery(view.state))).toMatchObject({ search: "(at n", regexp: false });
		expect(count()).toBe(1);
	});

	test("Ctrl+Enter and Ctrl+Alt+Enter replace all", () => {
		for (const keys of [{ ctrlKey: true }, { ctrlKey: true, altKey: true }]) {
			const { view, at, press } = open();
			expect(getSearchQuery(view.state).search).toBe("price");
			expect(press("Enter", at("replace"), keys)).toBe(true);
			expect(view.state.doc.toString()).toBe(text.replaceAll("price", "cost"));
		}
		// Without Ctrl it is one of them, as in VS Code.
		const { view, at, press } = open();
		press("Enter", at("replace"));
		press("Enter", at("replace"));
		expect(view.state.doc.toString().split("cost")).toHaveLength(2);
	});
});
