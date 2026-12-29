// Presses everything that a part of the running app shows, once with the mouse and once with a key, and Enter in each of its
// boxes, each time from the same beginning, and asks where the keyboard is afterwards and which key comes there next (ADR
// 0121). What it presses is found in the page: a new button is asked the same without anybody thinking of it. The parts of
// the app stand in runningKeyboardParts.ts.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunningApp } from "./runningApp";

/** One thing that can be pressed: what it says, and the how manieth it is of those that say the same. `box`: it is written in. */
type Thing = { id: string; says: string; nth: number; keys: boolean; blank: boolean; box: boolean };
/**
 * Where the keyboard is after a press: in which part of the window and on what; `lost` says why a key would reach nothing.
 * `stood`: that part was there before the press. `same`: it is the part that was pressed in, or the one one came from.
 * `left`: one came from somewhere else that is still there. `moved`: it is not on what was pressed, which may be gone.
 * `opened`: what has it, or the part it is in, was not there before. `types`: Enter is a new line there. `beside`: the row that
 * was pressed in is gone, and the keyboard is not on the row that stood next to it. `framed`: what has it is in a frame, and
 * what was pressed was not. `row`: Enter only opens what stands there. `back`: it is what one came from into the dialog or the
 * menu that was pressed in.
 */
type Place = { part: string; on: string; lost: string; left: boolean; stood: boolean; same: boolean; moved: boolean; opened: boolean; types: boolean; beside: string; framed: boolean; pressedGone: string; row: boolean; back: boolean };
/** What is not pressed in a part, and why. An entry that fits nothing any more fails the test. */
export type Left = { part: string; says: RegExp; why: string };
export type Part = {
	/** What a person calls it. */
	name: string;
	/** Where it stands in the page: what is pressed is in there, and what has the keyboard afterwards may be. */
	within: string;
	/** So many things are to be pressed in it at the least. Fewer, and it is not what is meant: empty, not open yet, or called something else. */
	least: number;
	/** Opens it, from the window as it was started, with the keyboard where a person would come from. */
	open: (hand: Hand) => Promise<void>;
	/** It has the keyboard itself while it is open, as a dialog has: nothing is gone back to. */
	holds?: boolean;
};

/** Put into the page before its own script: what it is still busy with, so that nothing is waited for by the clock. */
function watched() {
	// What the page kept as it was unloaded is not what the beginning had.
	const store = sessionStorage.getItem("the beginning");
	if (store) {
		localStorage.clear();
		for (const [name, value] of Object.entries(JSON.parse(store))) localStorage.setItem(name, value as string);
	}
	const calls = new Map<number, string>();
	const heard = new WeakSet<WebSocket>();
	const send = WebSocket.prototype.send;
	WebSocket.prototype.send = function (this: WebSocket, text: any) {
		try {
			const { id, method } = JSON.parse(text);
			if (id) calls.set(id, method);
			if (!heard.has(this)) this.addEventListener("message", (e) => void calls.delete(JSON.parse(e.data).id));
			heard.add(this);
		} catch {
			// No call of the app's.
		}
		return send.call(this, text);
	};
	const due = new Map<number, number>();
	const looked = new Map<string, number>();
	const [wait, unwait] = [window.setTimeout.bind(window), window.clearTimeout.bind(window)];
	(window as any).setTimeout = (run: any, ms = 0, ...rest: any[]) => {
		const id: number = wait(() => (due.delete(id), typeof run === "function" ? run(...rest) : undefined), ms) as any;
		// What looks again and again for something that does not come is no work.
		const again = (looked.get(String(run)) ?? 0) + 1;
		looked.set(String(run), again);
		if (ms <= 150 && (ms < 50 || again < 4)) due.set(id, ms);
		return id;
	};
	(window as any).clearTimeout = (id: number) => (due.delete(id), unwait(id));
	// What had the keyboard last outside of a dialog and a menu: it is had again after them.
	addEventListener("focusin", (e) => void ((e.target as Element).closest?.("[role=dialog], [role=alertdialog], [role=menu]") || ((window as any).__outside = e.target)), true);
	let changed = 0;
	new MutationObserver((all) => {
		// The cursor that blinks is no work.
		if (all.some((each) => !(each.target instanceof Element && each.target.closest(".cursors-layer, .cm-cursorLayer, .xterm")))) changed = performance.now();
	}).observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
	const frame = () => new Promise((done) => requestAnimationFrame(done));
	(window as any).__still = async (most: number) => {
		const from = performance.now();
		for (let quiet = 0; quiet < 2 && performance.now() - from < most; ) {
			const at = performance.now();
			await frame();
			await new Promise((done) => wait(done, 0));
			quiet = calls.size || due.size || changed >= at ? 0 : quiet + 1;
		}
		return performance.now() - from >= most ? `${[...calls.values()]} ${[...due.values()]}` : "";
	};
}

/** The rest of what is asked of the page. Nothing in it refers to anything outside it. */
function inPage() {
	const PRESS = "button, a[href], summary, [role=button], [role=tab], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=treeitem], [role=checkbox], [role=switch], [role=radio], [role=link], input[type=checkbox], input[type=radio], input[type=button], input[type=submit]";
	/** What is written in, but for scripts, documents and the terminal. */
	const BOX = "input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=range], [type=color], [type=file]), textarea:not(.inputarea, .xterm-helper-textarea)";
	/** The parts of the window, the inner before the outer. */
	const PARTS: [string, string][] = [
		["[role=menu]", "a menu"], [".find-widget", "the find bar"], ["[role=dialog], [role=alertdialog]", "a dialog"], [".toasts", "a notice"],
		["[data-panel]", "the panel"], [".bottom-bar", "the head of the bottom panel"], ["section.bottom", "the bottom panel"], [".sidebar", "the side panel"], [".rightbar", "the right panel"],
		[".statusbar", "the status bar"], ["nav.activity", "the activity bar"], [".menubar", "the title bar"], ["[role=tablist][aria-label='Open files']", "the tabs"], [".editors", "the editor"],
	];
	const clean = (text: string) => text.replace(/[\u200b\ufeff\ue000-\uf8ff]/g, "").replace(/\s+/g, " ").trim();
	/** What changes by itself from one time to the next is not told. */
	const steady = (text: string) => clean(text).replace(/\b(?:just now|now|(?:\d+|an?) (?:second|minute|hour)s? ago|\d+(?:\.\d+)? ?(?:s|m|ms|min)(?: ago)?)\b/gi, "a while ago").replace(/\b\d\d?:\d\d(?::\d\d)?(?: ?[AP]M)?\b/g, "0:00").replace(/\b[0-9a-f]{7,40}\b/g, "0000000");
	const drawn = (el: Element) => el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
	const off = (el: Element) => el.matches(":disabled, [aria-disabled=true]") || Boolean(el.closest("[inert], [aria-hidden=true]"));
	const says = (el: Element) => {
		const input = el as HTMLInputElement;
		const name = el.getAttribute("aria-label") || (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => (id && document.getElementById(id)?.textContent) || "").join(" ").trim() || (el.matches("input, textarea") ? input.labels?.[0]?.textContent || input.title || input.placeholder : "") || clean((el as HTMLElement).innerText ?? "") || el.getAttribute("title") || "";
		const role = el.getAttribute("role") ?? (el.matches("a") ? "link" : el.matches("input") ? input.type : el.tagName.toLowerCase());
		return `${role} "${steady(name).slice(0, 90)}"`;
	};
	const partOf = (el: Element): [Element, string] => {
		for (let at: Element | null = el; at; at = at.parentElement)
			for (const [fits, name] of PARTS) if (at.matches(fits)) return [at, at.matches("[data-panel]") ? `${name} ${at.getAttribute("data-panel")}` : name];
		return [document.body, "the window"];
	};
	/** What shows it once the mouse is there: the nearest thing around it that is in sight. */
	const around = (el: Element): Element => (drawn(el) ? el : around(el.parentElement!));
	const roots = (within: string) => [...document.querySelectorAll(within)].filter(drawn);
	const row = (el: Element) => el.closest("[data-row], [role=option], [role=treeitem], [role=row], li, tr, .row, .settings-item, .settings-toc-item, .settings-swatch, .settings-theme-bar > button, .cust-nav-item, .wb-code-row, .wb-card");
	/** Rows that are alike are pressed at both ends of their list: of the buttons in them too. By their making, not by their words. */
	const making = (each: Element) => `${each.tagName} ${each.getAttribute("role")} ${each.hasAttribute("aria-expanded")} ${[...each.classList].filter((name) => !/^(?:selected|active|current|focused|modified|empty|on|open)$/.test(name)).join(".")}`;
	const kind = (el: Element) => {
		const of = row(el);
		if (!of) return "";
		// A button's own words without those of its row: "Stage" and "Discard" are two kinds, "Stage a" and "Stage b" one.
		const said = [...of.querySelectorAll(PRESS)].reduce((text, each) => text.replace(clean((each as HTMLElement).innerText), ""), clean((of as HTMLElement).innerText));
		const words = new Set(said.split(/[\s:]+/));
		return `${making(of)} / ${of === el ? "" : `${making(el)} ${clean(el.getAttribute("aria-label") ?? el.getAttribute("title") ?? (el as HTMLElement).innerText).split(/[\s:]+/).filter((word) => !words.has(word) && !/[\d./]|^(?:for|of|in|to|at|with|the|a)$/.test(word)).join(" ")}`}`;
	};
	const ends = <T extends { el: Element }>(things: T[]) => {
		const last = new Map<string, T>();
		const first = new Map<string, T>();
		for (const each of things) {
			const its = kind(each.el);
			if (!first.has(its)) first.set(its, each);
			last.set(its, each);
		}
		return things.filter((each) => !kind(each.el) || first.get(kind(each.el)) === each || last.get(kind(each.el)) === each);
	};
	/** What can be pressed in there, and also what only shows while the mouse is over its row. */
	const all = (within: string) => {
		const found = new Set<Element>();
		for (const root of roots(within)) for (const el of root.querySelectorAll(`${PRESS}, ${BOX}`)) if (!off(el) && (drawn(el) || (row(el) && drawn(row(el)!)))) found.add(el);
		const counts = new Map<string, number>();
		return [...found].map((el) => {
			// A row says something else while the mouse is over it: it is known by its key.
			const id = `${el.getAttribute("data-row") ?? says(el)}`;
			const nth = counts.get(id) ?? 0;
			counts.set(id, nth + 1);
			return { el: el as HTMLElement, id, says: says(el), nth };
		});
	};
	let before: Element | null = null;
	let pressed: { el: HTMLElement; surfaces: Element[]; was: string; on: Element[]; outside: Element | null; row: HTMLElement | null; rows: Element[]; boxes: Set<Element>; framed: boolean } | null = null;
	const ON = ["aria-expanded", "aria-selected", "aria-checked", "aria-pressed"];
	const state = (el: Element) => `${ON.map((name) => el.getAttribute(name))} ${(el as HTMLInputElement).checked}`;
	const middle = (el: Element | undefined) => {
		if (!el) return null;
		el.scrollIntoView({ block: "nearest", inline: "nearest" });
		const box = el.getBoundingClientRect();
		return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
	};
	let stood = new Set<Element>();
	const standing = () => new Set([...document.querySelectorAll(PARTS.map(([fits]) => fits).join())].filter(drawn));
	/** The row that stands now where the pressed one stood, of those that were beside it. */
	const nextRow = () => {
		if (!pressed?.row || pressed.row.isConnected) return null;
		const at = pressed.rows.indexOf(pressed.row);
		return pressed.rows.slice(at + 1).find(drawn) ?? pressed.rows.slice(0, at).findLast(drawn) ?? null;
	};
	let [came, catching] = [false, null as Element | null];
	/** The key comes there, and does nothing: what it would do is not asked, and nothing has to be put back. */
	const caught = (e: Event) => ((came = true), e.preventDefault(), e.stopImmediatePropagation());

	return {
		things: (within: string) => ends(all(within)).map(({ el, id, says, nth }) => ({ id, says, nth, keys: el.tabIndex >= 0 || el.hasAttribute("tabindex"), blank: el.matches("[type=checkbox], [type=radio], [role=checkbox], [role=switch], [role=radio]"), box: el.matches(BOX) })),
		/** The place that the keyboard comes from. */
		keep: () => void (before = document.activeElement),
		back: () => {
			if (before && drawn(before) && document.activeElement !== before) (before as HTMLElement).focus({ preventScroll: true });
			return document.activeElement === before;
		},
		/** What a person sees, in words: the same again is the same beginning. */
		face: () => {
			const marks = [...document.querySelectorAll(`${PRESS}, input, select, textarea`)].filter((el) => drawn(el) || (row(el) && drawn(row(el)!))).map((el) => `${el.hasAttribute("data-row") ? "" : says(el)} ${["aria-expanded", "aria-selected", "aria-checked", "aria-pressed", "aria-current"].map((name) => el.getAttribute(name)?.[0] ?? "-").join("")} ${off(el) ? "off" : ""} ${el.matches("input, select, textarea") ? `${(el as HTMLInputElement).value}${(el as HTMLInputElement).checked ?? ""}` : ""}`);
			// The names of parameters are put between the words of a script when the language server has them, sooner or later.
			const without = document.head.appendChild(document.createElement("style"));
			// What a shell writes, and when, is its own. So are the lines of Output, but not whether there are any. Hidden like this they keep their room, and nothing scrolls.
			without.textContent = ".view-line [class*=dyn-rule], .xterm, .xterm *, .output-line, .output-line * { visibility: hidden !important; }";
			const text = document.body.innerText + (document.querySelector(".output-line") ? "\nOutput has lines" : "");
			without.remove();
			return `${steady(text)}\n${marks.join("\n")}`;
		},
		/** Where to press: made visible, with its row under the mouse where it shows only then. */
		over: (within: string, id: string, nth: number) => {
			const hit = all(within).find((each) => each.id === id && each.nth === nth);
			if (!hit) return null;
			const el = around(hit.el);
			el.scrollIntoView({ block: "nearest", inline: "nearest" });
			const box = el.getBoundingClientRect();
			return { x: box.left + Math.min(box.width / 2, 200), y: box.top + box.height / 2 };
		},
		take: (within: string, id: string, nth: number, focus: boolean) => {
			const hit = all(within).find((each) => each.id === id && each.nth === nth);
			if (!hit) return { error: "It is gone." };
			const { el } = hit;
			stood = standing();
			const its = el.closest<HTMLElement>("[data-row]");
			const rows = its ? [...its.parentElement!.children].filter((each) => each === its || (drawn(each) && each.matches("[data-row]"))) : [];
			pressed = { el, row: its, rows, boxes: new Set(document.querySelectorAll(BOX)), framed: el.matches(":focus-visible"), surfaces: [...roots(within), partOf(el)[0]], outside: (window as any).__outside ?? null, was: state(el), on: [...document.querySelectorAll(ON.map((name) => `[${name}=true]`).join())] };
			if (focus) {
				// Tab leads there: what was pressed before is done with.
				for (const type of ["keydown", "keyup"]) document.dispatchEvent(new KeyboardEvent(type, { key: "Tab" }));
				// The buttons of a row show once the keyboard is on the row: Tab leads to them from there.
				if (!drawn(el)) ([row(el), ...around(el).querySelectorAll("button, a[href], [tabindex]")] as (HTMLElement | null)[]).find((each) => each && drawn(each) && (each.focus({ preventScroll: true }), document.activeElement === each));
				el.focus();
			}
			if (!drawn(el)) return { error: "It does not show." };
			if (focus) return document.activeElement === el ? { x: 0, y: 0 } : { error: "It does not take the keyboard." };
			const box = el.getBoundingClientRect();
			// A row holds buttons of its own: it is pressed beside them.
			for (const [across, down] of [[0.5, 0.5], [0.25, 0.5], [0.1, 0.5], [0.75, 0.5], [0.04, 0.5], [0.5, 0.2]] as const) {
				const [x, y] = [box.left + box.width * across, box.top + box.height * down];
				const top = document.elementFromPoint(x, y);
				if (top && (top === el || (el.contains(top) && top.closest(PRESS) === el) || (el.matches("input") && top.closest("label")?.contains(el)))) return { x, y };
			}
			return { error: "Something lies over it." };
		},
		place: () => {
			const at = document.activeElement;
			const gone = !pressed ? "" : !pressed.el.isConnected || !drawn(pressed.el) ? "gone" : off(pressed.el) ? "greyed" : "";
			if (!at || at === document.body) return { part: "", on: "nothing", lost: "on nothing", left: false, stood: false, same: false, moved: true, opened: false, types: false, beside: "", framed: false, pressedGone: gone, row: false, back: false };
			const [part, name] = partOf(at);
			const script = at.closest(".monaco-editor") && !at.closest(".find-widget") ? "the code editor" : at.closest(".cm-editor") ? "the document editor" : at.closest(".xterm") ? "the terminal" : "";
			const on = script || says(at);
			const next = nextRow();
			const its = at.closest<HTMLElement>("[data-row]");
			// A new row may have come between them, such as the same file among what is staged, or it is the same row at another place.
			const isBetween = () => {
				const now = [...next!.parentElement!.children].filter((each) => each.matches("[data-row]"));
				return Boolean(its) && now.includes(its!) && !pressed!.rows.includes(its!) && Math.abs(now.indexOf(its!) - now.indexOf(next!)) === 1;
			};
			const isBeside = !next || !partOf(next)[0].contains(at) || next.contains(at) || its?.dataset.row === pressed!.row!.dataset.row || isBetween();
			// After a dialog one is where one was before it, as long as that is there.
			const outside = pressed?.outside;
			const asked = Boolean(outside && pressed!.el.closest("[role=dialog], [role=alertdialog]") && partOf(outside)[0].contains(at));
			const same = asked || Boolean(pressed?.surfaces.some((each) => each.contains(at))) || Boolean(before && drawn(before) && partOf(before)[0].contains(at));
			const left = gone === "gone" && !at.closest("[role=dialog], [role=alertdialog], [role=menu]") && Boolean(outside && drawn(row(outside) ?? outside) && !partOf(outside)[0].contains(at));
			return { part: name, on, left, lost: !drawn(at) ? "on something hidden" : off(at) ? "on something greyed out" : "", stood: stood.has(part), same, moved: at !== pressed?.el, opened: !stood.has(part) || (at.matches(BOX) && !pressed?.boxes.has(at)), types: Boolean(script), beside: isBeside ? "" : says(next!), framed: at.matches(":focus-visible") && !pressed?.framed && !script && !at.matches(BOX), pressedGone: gone, row: at.matches("td, [data-row]:not(.palette-item)"), back: at === outside };
		},
		/** Where to press to have it as before, for what goes there and back: a switch itself, and of several the one that was on. */
		undo: () => {
			if (!pressed) return null;
			const { el, was, on } = pressed;
			if (drawn(el) && !off(el) && state(el) !== was && (el.hasAttribute("aria-expanded") || !el.matches("[role=tab], [role=option], [role=radio], [type=radio]"))) return middle(el);
			return middle(on.find((each) => drawn(each) && !off(each) && !ON.some((name) => each.getAttribute(name) === "true")));
		},
		/** Whether a file in front has changes that are not saved. */
		typed: () => Boolean(document.querySelector(".tab.active.dirty")),
		/** Whether the next key reaches something: told by what the browser gives it to. */
		listen: () => {
			(window as any).__reached = [];
			addEventListener("keydown", (e) => void (window as any).__reached.push(!(e.target instanceof Element) || e.target === document.body || e.target === document.documentElement ? "nothing" : says(e.target as Element)), { capture: true, once: true });
		},
		reached: () => (window as any).__reached[0] ?? "no key",
		/** From now on: whether a key comes to what has the keyboard now. */
		wait: () => {
			[came, catching] = [false, document.activeElement];
			catching?.addEventListener("keydown", caught, true);
		},
		came: () => (catching?.removeEventListener("keydown", caught, true), came),
	};
}

const NOW = { Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, " ": { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " } };

/** Windows keeps a file from others while a program, such as its virus scanner, has it open: it is asked for again for a while. */
function inTime<T>(work: () => T): T {
	for (const from = Date.now(); ; Bun.sleepSync(20)) {
		try {
			return work();
		} catch (why) {
			if (!["EBUSY", "EPERM", "EACCES"].includes((why as { code?: string }).code ?? "") || Date.now() - from > 5000) throw why;
		}
	}
}

/** The files of a folder with what is in them. */
function kept(folder: string): Map<string, Buffer> {
	const files = new Map<string, Buffer>();
	// What git and the databases keep for themselves differs from one time to the next.
	const walk = (at: string) => {
		for (const entry of readdirSync(join(folder, at), { withFileTypes: true })) {
			const path = at ? `${at}/${entry.name}` : entry.name;
			if (entry.isDirectory()) walk(path);
			else if (entry.isFile()) files.set(path, inTime(() => readFileSync(join(folder, path))));
		}
	};
	if (existsSync(folder)) walk("");
	return files;
}

function putBack(folder: string, files: Map<string, Buffer>) {
	const now = kept(folder);
	for (const [path, text] of files) if (!now.get(path)?.equals(text)) mkdirSync(dirname(join(folder, path)), { recursive: true }), inTime(() => writeFileSync(join(folder, path), text));
	for (const path of now.keys()) if (!files.has(path)) inTime(() => rmSync(join(folder, path), { force: true }));
}

export class Hand {
	readonly slow: string[] = [];
	constructor(readonly app: RunningApp) {}
	private get browser() {
		return this.app["browser"];
	}
	page<T>(name: string, ...args: unknown[]): Promise<T> {
		return this.browser.evaluate<T>(`(window.__pressing ??= (${inPage})()).${name}(...${JSON.stringify(args)})`);
	}
	async still(most = 2500) {
		const said = await this.browser.evaluate<string>(`window.__still(${most})`);
		if (said) this.slow.push(said);
	}
	async ready() {
		await this.browser.send("Page.addScriptToEvaluateOnNewDocument", { source: `(${watched})()` });
	}
	/** The page anew: as it was left, or with what is given in its store. */
	async load(store?: string) {
		await this.app.measure(store ? `sessionStorage.setItem("the beginning", ${JSON.stringify(store)})` : `sessionStorage.removeItem("the beginning")`);
		await this.browser.send("Page.navigate", { url: this.app["url"] });
		await this.app.until("the window is drawn", () => this.browser.evaluate<boolean>("Boolean(window.__still) && document.querySelectorAll('button').length > 5").catch(() => false), 60_000);
		// It starts with the page, and what it knows of the open file is part of the beginning.
		await this.app.until("the language server runs", () => this.browser.evaluate<boolean>("Boolean(document.querySelector('.statusbar [aria-label^=\"Language server\"][aria-label*=\" running\"]'))"), 60_000);
		await this.still();
	}
	/** The app's own process ends, and starts again at the same address. Killed, it would take the project with it. */
	async stop() {
		await this.app["leave"]("end");
	}
	async start() {
		await this.app["serve"]();
	}
	/** Keys, by their names as in `app.keys`. */
	async keys(...combos: string[]) {
		for (const combo of combos) {
			await this.browser.combo(combo.replace("mod", this.app["mac"] ? "meta" : "ctrl"));
			await this.still();
		}
	}
	/** Typed in one go: what somebody types is not what is asked here. */
	async type(text: string) {
		await this.browser.send("Input.insertText", { text });
		await this.still();
	}
	/** Pressed by the mouse: what a selector fits, once it is there. */
	async click(what: string, how: { button?: "left" | "right"; count?: number; modifiers?: number } = {}) {
		let at: { x: number; y: number } | null = null;
		// While the window is still being drawn it moves on, and the press would miss it.
		const stands = async () => {
			const was = at;
			return Boolean((at = await place())) && was?.x === at!.x && was?.y === at!.y;
		};
		const place = () => this.browser.evaluate<typeof at>(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(what)})].find((each) => each.getClientRects().length); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const box = el.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
		await this.app.until(`${what} is there and stands still`, async () => (await stands()) || (await Bun.sleep(30), false));
		await this.browser.click(at!, how);
		await this.still();
	}
	/** Pressed by the mouse: the first in there that says so, such as `button "Edit"`. */
	async press(within: string, says: string) {
		let at: { x: number; y: number } | null = null;
		await this.app.until(`${says} is there`, async () => Boolean((at = await this.page("over", within, says, 0))));
		await this.at(at!);
		await this.still();
	}
	/** Whether it is in sight. */
	sees(what: string): Promise<boolean> {
		return this.browser.evaluate<boolean>(`[...document.querySelectorAll(${JSON.stringify(what)})].some((each) => each.getClientRects().length > 0)`);
	}
	/** A command by its words, as in the list of all commands. */
	async command(words: string) {
		await this.keys("mod+shift+p");
		await this.type(words);
		await this.keys("enter");
	}
	async there(what: string) {
		await this.app.until(`${what} is there`, () => this.sees(what));
		await this.still();
	}
	/** A file of the project, as with Ctrl+P. */
	async file(name: string) {
		const open = () => this.browser.evaluate<boolean>(`[...document.querySelectorAll("[role=tab][aria-selected=true]")].some((tab) => tab.innerText.includes(${JSON.stringify(name)}))`);
		if (await open()) return;
		await this.keys("mod+p");
		await this.type(name);
		await this.keys("enter");
		await this.app.until(`${name} is open`, open);
		await this.still();
	}
	/** A panel by the name of its button at the side of the window. The keyboard is where it was before. */
	async panel(id: string, button: string) {
		if (!(await this.sees(`[data-panel="${id}"]`))) await this.click(`nav.activity [aria-label^="${button}"]`);
		await this.there(`[data-panel="${id}"]`);
	}
	mouse(to = { x: 720, y: 6 }) {
		return this.browser.move(to);
	}
	/** `at`: when it was pressed, in ms, for a hand that is quicker than this machine. */
	async send(type: "keyDown" | "keyUp", key: "Enter" | " ", { autoRepeat = false, at = Date.now() } = {}) {
		const { text, ...rest } = NOW[key];
		// Newer browsers take no time from outside: on a slow machine a key 0.2 s after another one was one of seconds later.
		// So the page says it, for this key alone.
		await this.browser.evaluate(`(() => {
			if (!window.__stamp) {
				const own = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp").get;
				Object.defineProperty(Event.prototype, "timeStamp", { configurable: true, get() { return this.type === "keydown" && window.__stamp.at !== null ? window.__stamp.at : own.call(this); } });
			}
			window.__stamp = { at: performance.now() - (Date.now() - ${at}) };
		})()`);
		await this.browser.send("Input.dispatchKeyEvent", { type, ...rest, ...(type === "keyDown" ? { text, autoRepeat } : {}) });
		// What was pressed may have opened the page anew.
		await this.browser.evaluate("window.__stamp && (window.__stamp.at = null)").catch(() => {});
	}
	/** Whether a key that is pressed now, or is still held down, comes to what has the keyboard. It does nothing there. */
	async comes(key: "Enter" | " ", how: { autoRepeat?: boolean; at?: number } = {}) {
		await this.page("wait");
		await this.send("keyDown", key, how);
		if (!how.autoRepeat) await this.send("keyUp", key, how);
		return this.page<boolean>("came");
	}
	at(where: { x: number; y: number }) {
		return this.browser.click(where);
	}
}

/** Presses Enter or the blank, and gives the time at which that was: one more is pressed soon after it, however long the app takes for the first. */
export async function pressAt(app: RunningApp, key: "Enter" | " ", at = Date.now()): Promise<number> {
	const hand = new Hand(app);
	// A press of a time to come is waited for: what goes on until then goes on.
	await Bun.sleep(Math.max(0, at - Date.now()));
	await hand.send("keyDown", key, { at });
	await hand.send("keyUp", key, { at });
	await app["browser"].settle(1500);
	return at;
}

/** Enter, held a little too long. */
export async function holdEnter(app: RunningApp) {
	const hand = new Hand(app);
	for (const autoRepeat of [false, true, true, true]) await hand.send("keyDown", "Enter", { autoRepeat });
	await hand.send("keyUp", "Enter");
}

/** What throws something away says so at the start of its name: nobody is given the keyboard there who did not go there. */
const THROWS = /^button "(?:Move to (?:trash|Recycle Bin)|Discard|Delete|Remove|Drop|Clear|Abort|Unlink|Leave out|Reset)/;

export type Outcome = { part: string; says: string; by: "mouse" | "Enter" | "the blank"; at: string; wrong: string; back: string; ms: number };

/** Presses everything in the parts, one after the other, and says what came of each. With KEYS_LOG=1 it prints them as they come. */
export async function pressEverything(app: RunningApp, parts: Part[], leftOut: Left[], begin?: (hand: Hand) => Promise<void>): Promise<{ outcomes: Outcome[]; unfit: string[] }> {
	const hand = new Hand(app);
	const outcomes: Outcome[] = [];
	const unfit: string[] = [];
	await hand.ready();
	await hand.load();
	await begin?.(hand);
	const folders = [join(app.base, "work"), join(app.base, "home", ".config")];
	/** What only the app's own process reads: put back while it does not run. */
	const own = join(app.base, "home", ".local");
	const disk = () => folders.map(kept);
	let first = disk();
	await hand.stop();
	const owned = kept(own);
	await hand.start();
	const fresh = await app.measure<string>("JSON.stringify(localStorage)");
	/** Everything on the disk as it was at first. */
	const restore = () => folders.forEach((folder, i) => putBack(folder, first[i]!));
	const written = () => disk().map((files) => [...files].map(([path, text]) => `${path} ${Bun.hash(text)}`).sort().join("\n")).join("\n");
	for (const part of parts) {
		let beginning = "";
		let shore = "";
		/** How often in a row it was no use to wait for the app to show files that were put back. */
		let vain = 0;
		const settleDown = async () => {
			await hand.mouse();
			if (!part.holds) await hand.page("back");
			await hand.still();
			return hand.page<string>("face");
		};
		let store = fresh;
		/** Opened from the page anew. What is there comes by and by: it is waited for until it is as at the beginning. */
		const anew = async (most: number) => {
			restore();
			await hand.load(store);
			await part.open(hand);
			await hand.there(part.within);
			await hand.page("keep");
			let now = await settleDown();
			for (const from = Date.now(); now !== beginning && Date.now() - from < most; now = await settleDown()) await Bun.sleep(50);
			return now;
		};
		/** The same beginning again, by the shortest way that leads there. Gives which one it was. */
		const again = async (opened: boolean, stubborn: boolean): Promise<string> => {
			/** Files are put back beside the app, which then shows them as they were, by and by. */
			const same = async () => {
				if (written() === shore) return (await settleDown()) === beginning;
				restore();
				for (const from = Date.now(); Date.now() - from < (vain < 3 ? 700 : 0); await Bun.sleep(30)) if ((await settleDown()) === beginning && written() === shore) return (vain = 0), true;
				vain++;
				return false;
			};
			if (opened) await hand.keys("escape");
			if (part.holds && !(await hand.sees(part.within))) await part.open(hand).catch(() => {});
			if (await same()) return opened ? "Escape" : "as it was";
			const at = await hand.page<{ x: number; y: number } | null>("undo");
			if (at) {
				await hand.at(at);
				await hand.still();
				if (await same()) return "undone";
			}
			if (part.holds) {
				await hand.keys("escape");
				await part.open(hand).catch(() => {});
				for (const from = Date.now(); Date.now() - from < 1000; await Bun.sleep(30)) if (await same()) return "opened again";
			}
			// A comparison took the place of the editor, or a file was changed in it.
			if (await hand.sees(".review-head")) {
				await hand.keys("escape");
				if (await same()) return "Escape";
			} else if (!part.holds && (await hand.page<boolean>("typed"))) {
				await hand.keys("mod+z");
				if (await same()) return "Ctrl+Z";
			}
			if (!stubborn && (await anew(2500)) === beginning) return "anew";
			await hand.stop();
			putBack(own, owned);
			restore();
			await hand.start();
			const now = await anew(8000);
			if (now === beginning) return "all anew";
			const [is, was] = [now.split("\n"), beginning.split("\n")];
			// The words of the window are one long line: it is told from where the two are no longer the same.
			const [there, then] = [is.filter((line) => !was.includes(line)), was.filter((line) => !is.includes(line))];
			const from = Math.max(0, [...(there[0] ?? "")].findIndex((letter, i) => letter !== then[0]?.[i]) - 40);
			const other = [...there.slice(0, 3), "instead of", ...then.slice(0, 3)].map((line) => (line.length > 300 ? line.slice(from, from + 300) : line));
			beginning = now;
			return `NOT THE SAME: ${other.join(" | ")}`;
		};
		/** Which keys come to what has the keyboard now, after a press at a time of what is `says`. Says what is wrong with that. */
		const keysThere = async (place: Place, by: string, says: string, at: number) => {
			const key = by === "the blank" ? " " : "Enter";
			// It was held down for the thing that was pressed, and for nothing else.
			const goesOnHeld = by === "Enter" && (await hand.comes(key, { autoRepeat: true, at: at + 50 }));
			if (by === "Enter") await hand.send("keyUp", key);
			if (goesOnHeld) return "the key, held down, goes on there";
			// Nobody meant the button with the first key after the mouse.
			if (by === "mouse") return (await hand.comes(key)) ? "" : "the first key after the mouse is lost";
			// In a script it is typed. What was opened is what the next key is for, and so is the same thing, drawn anew.
			if (place.types || place.opened || (place.on === says && place.pressedGone)) return "";
			const soon = await hand.comes(key, { at: at + 200 });
			// Whoever is led to a row, or is back at the one that one came from, opens it with the next key, however quick.
			if (key === "Enter" && place.row && (!place.pressedGone || place.back)) return soon ? "" : "Enter is lost on a row that one was led to";
			if (soon) return "the key, pressed once more, does something else";
			return (await hand.comes(key)) ? "" : "more than one press is lost";
		};
		/** Whether what is pressed next reaches something, and leaves the keyboard somewhere. In a list to choose from, `chooses`, Down may bring up a question. */
		const goesOn = async (chooses: boolean) => {
			for (const combo of ["mod+z", "mod+s", "down"]) {
				await hand.page("listen");
				await hand.keys(combo);
				if ((await hand.page<string>("reached")) === "nothing") return `${combo} reaches nothing`;
				const { lost, stood } = await hand.page<Place>("place");
				if (lost) return `after ${combo} ${lost}`;
				if (!stood && !(chooses && combo === "down")) return `${combo} opens something`;
			}
			return "";
		};
		await anew(0);
		// From here on it starts as it was left now: with the files open and the panels where they are.
		first = disk();
		await hand.load();
		store = await app.measure<string>("JSON.stringify(localStorage)");
		beginning = await anew(0);
		// It has been the same for a while: nothing of it is still on its way.
		for (let before = ""; before !== beginning; beginning = await settleDown()) (before = beginning), await Bun.sleep(700);
		shore = written();
		first = disk();
		if ((await hand.page<Place>("place")).lost) throw new Error(`${part.name}: the keyboard is on nothing before anything is pressed.`);
		const things = await hand.page<Thing[]>("things", part.within);
		const left = leftOut.filter((each) => each.part === part.name);
		for (const { says: fits } of left) if (!things.some(({ says }) => fits.test(says))) unfit.push(`${part.name}: ${fits}`);
		const pressing = things.filter(({ says }) => !left.some((each) => each.says.test(says)));
		if (pressing.length < part.least) throw new Error(`${part.name}: there are ${pressing.length} things to press, and at least ${part.least} are to be there.`);
		for (const { id, says, nth, keys, blank, box } of pressing) {
			// What the app's own process keeps, such as a pin, is only put back with it.
			let stubborn = false;
			for (const by of [!box && "mouse", keys && (!box && (blank || says.length % 2) ? "the blank" : "Enter")] as const) {
				if (!by) continue;
				const from = performance.now();
				const over = await hand.page<{ x: number; y: number } | null>("over", part.within, id, nth);
				if (over && by === "mouse") await hand.mouse(over);
				const at = await hand.page<any>("take", part.within, id, nth, by !== "mouse");
				// Some buttons of a row are for the mouse only: the keys have a menu or a shortcut for the same.
				if (by !== "mouse" && at.error === "It does not show.") continue;
				let place: Place | null = null;
				let wrong = at.error ?? "";
				if (!wrong) {
					const key = by === "Enter" ? "Enter" : " ";
					const when = Date.now();
					if (by === "mouse") await hand.at(at);
					else await hand.send("keyDown", key);
					// The blank presses once it is let go of, and Enter at once.
					if (by === "the blank") await hand.send("keyUp", key);
					await hand.still();
					place = await hand.page<Place>("place");
					// It may be led to something new, or to the editor, but to nothing else that was there before.
					wrong = place.lost || (place.same || !place.stood || place.part === "the editor" ? "" : `in ${place.part}, where nobody was`);
					// What was asked in a dialog is over: one is where one was asked.
					if (!wrong && part.holds && place.stood && place.left) wrong = `in ${place.part}, and not where it was before`;
					const returned = Boolean(place.pressedGone) && place.stood;
					// A question that was only just asked is not answered with that either.
					if (!wrong && (returned || !place.stood) && THROWS.test(place.on)) wrong = `on ${place.on}, which throws something away`;
					if (!wrong && place.beside) wrong = `on ${place.on}, and not on the next row, ${place.beside}`;
					if (!wrong && returned && by === "mouse" && place.framed) wrong = "in a frame after a press of the mouse";
					if (!wrong && place.moved) wrong = await keysThere(place, by, says, when);
					else if (by === "Enter") await hand.send("keyUp", key);
					if (!wrong && place.pressedGone === "gone" && place.stood) wrong = await goesOn(place.on.startsWith("select "));
				}
				const back = await again(Boolean(place && !place.stood && !place.lost), stubborn);
				stubborn = back === "all anew";
				outcomes.push({ part: part.name, says: `${says}${nth ? ` #${nth + 1}` : ""}`, by, at: place ? `${place.part}: ${place.on}${place.pressedGone ? ` [${place.pressedGone}]` : ""}` : "", wrong, back, ms: Math.round(performance.now() - from) });
				if (process.env.KEYS_LOG) console.log(JSON.stringify(outcomes.at(-1)));
			}
		}
		if (process.env.KEYS_LOG && hand.slow.length) console.log("busy", hand.slow.splice(0));
	}
	return { outcomes, unfit };
}
