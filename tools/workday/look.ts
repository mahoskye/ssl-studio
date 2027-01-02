// What is on the screen, as text: only what a person would see there now, each thing that can be used with a number to
// click it by. It is put into the page as source, so nothing in it may refer to anything outside it.
function inPage() {
	const refs = new Map<number, Element>();
	const numbers = new WeakMap<Element, number>();
	let next = 1;
	const USABLE = "button,a[href],input,select,textarea,summary,[role=button],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=treeitem],[role=checkbox],[role=switch],[role=radio],[role=link],[role=combobox],[role=textbox],[role=slider],[contenteditable=true]";
	const PLACE = "[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[role=tree],[role=tablist],[role=toolbar],[role=alert],[role=status],nav,aside,header,footer,main,section[aria-label],form";
	const BLOCK = /^(block|flex|grid|list-item|table|table-row|table-cell)$/;
	const clean = (text: string) => text.replace(/[\u200b\ufeff\ue000-\uf8ff]/g, "").replace(/\s+/g, " ").trim();
	const cut = (text: string, most = 140) => (text.length > most ? `${text.slice(0, most)}…` : text);

	const box = (el: Element) => el.getBoundingClientRect();
	const onScreen = (r: DOMRect) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
	const middle = (el: Element) => {
		const r = box(el);
		const x = (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2;
		const y = (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2;
		return { x, y };
	};
	/** What lies over the middle of an element, when that is something else. */
	const over = (el: Element): Element | null => {
		const { x, y } = middle(el);
		const top = document.elementFromPoint(x, y);
		return !top || el.contains(top) || top.contains(el) || (el instanceof HTMLInputElement && top.closest("label")?.contains(el)) ? null : top;
	};
	const numberOf = (el: Element) => {
		let n = numbers.get(el);
		if (!n) {
			n = next++;
			numbers.set(el, n);
			refs.set(n, el);
		}
		return n;
	};
	const nameOf = (el: Element) => {
		const labelled = el.getAttribute("aria-labelledby");
		const label = el.getAttribute("aria-label") || (labelled ? labelled.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ") : "");
		const input = el as HTMLInputElement;
		return clean(label || (el.matches("input,select,textarea") ? input.labels?.[0]?.textContent || input.placeholder || input.title || input.name : (el as HTMLElement).innerText || el.getAttribute("title") || ""));
	};
	const roleOf = (el: Element) => el.getAttribute("role") || ({ A: "link", INPUT: (el as HTMLInputElement).type === "text" ? "textbox" : (el as HTMLInputElement).type, SELECT: "select", TEXTAREA: "textbox", SUMMARY: "summary" } as Record<string, string>)[el.tagName] || el.tagName.toLowerCase();
	const states = (el: Element) => {
		const out: string[] = [];
		for (const [name, says] of [["aria-expanded", "expanded"], ["aria-selected", "selected"], ["aria-checked", "checked"], ["aria-pressed", "pressed"], ["aria-current", "current"]] as const) {
			const value = el.getAttribute(name);
			if (value === "true" || (value && value !== "false")) out.push(says);
			else if (value === "false" && name === "aria-expanded") out.push("closed");
		}
		if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") out.push("disabled");
		if (el.matches("input,select,textarea")) {
			const input = el as HTMLInputElement;
			if (input.type === "checkbox" || input.type === "radio") out.push(input.checked ? "on" : "off");
			else if (input.value) out.push(`= "${cut(clean(el instanceof HTMLSelectElement ? (el.selectedOptions[0]?.text ?? "") : input.type === "password" ? "***" : input.value), 200)}"`);
		}
		if (el instanceof HTMLSelectElement) out.push(`can be: ${cut([...el.options].map((o) => `"${clean(o.text)}"`).join(", "), 400)}`);
		if (el === document.activeElement) out.push("HAS THE KEYBOARD");
		return out.length ? ` (${out.join(", ")})` : "";
	};

	const editorText = (el: Element) => {
		const top = box(el).top;
		const lines = [...el.querySelectorAll<HTMLElement>(".view-lines .view-line")].filter((l) => onScreen(box(l))).sort((a, b) => box(a).top - box(b).top);
		const numbersAt = new Map([...el.querySelectorAll<HTMLElement>(".margin-view-overlays .line-numbers")].map((n) => [Math.round(box(n).top - top), clean(n.innerText)]));
		return lines.map((l) => `${(numbersAt.get(Math.round(box(l).top - top)) ?? "").padStart(5)} | ${(l.textContent ?? "").replace(/\u00a0/g, " ").trimEnd()}`);
	};

	const look = (within?: string) => {
		const out: string[] = [];
		// A closed find bar stays on the page as a hidden dialog.
		const root = within ? [...document.querySelectorAll(within)].find((e) => !e.closest("[aria-hidden=true]")) : document.body;
		if (!root) return `Nothing on the page fits ${within}.`;
		let line = "";
		const flush = () => {
			const text = clean(line);
			line = "";
			if (text && !/^[\s·|]*$/.test(text)) out.push(cut(text, 400));
		};
		const walk = (el: Element) => {
			if (el.matches("script,style,noscript,template,svg defs")) return;
			const style = getComputedStyle(el);
			if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return;
			const r = box(el);
			if (style.display !== "contents" && (r.width === 0 || r.height === 0) && style.overflow !== "visible") return;
			if (el.matches(".visually-hidden")) return;
			if (el.matches(".monaco-editor")) {
				if (!onScreen(r)) return;
				flush();
				const writes = el.contains(document.activeElement) ? ", HAS THE KEYBOARD" : "";
				const lines = editorText(el);
				out.push(`[${numberOf(el)}] code editor (${lines.length} lines in sight${writes})`, ...lines);
				for (const widget of el.querySelectorAll(".suggest-widget.visible .monaco-list-row, .parameter-hints-widget.visible, .monaco-hover:not(.hidden), .rename-box, .find-widget.visible")) if (onScreen(box(widget))) out.push(`    ${widget.matches(".monaco-list-row") ? `suggestion [${numberOf(widget)}]` : "box"}: ${cut(clean((widget as HTMLElement).innerText), 300)}`);
				return;
			}
			if (el.matches(".cm-editor")) {
				if (!onScreen(r)) return;
				flush();
				out.push(`[${numberOf(el.querySelector(".cm-content") ?? el)}] document editor${el.contains(document.activeElement) ? " (HAS THE KEYBOARD)" : ""}`, ...[...el.querySelectorAll<HTMLElement>(".cm-content > *")].filter((l) => onScreen(box(l))).map((l) => `      | ${l.innerText.replace(/\n+/g, " ⏎ ").trimEnd()}`));
				return;
			}
			if (el.matches(".xterm")) {
				if (!onScreen(r)) return;
				flush();
				const rows = [...el.querySelectorAll<HTMLElement>(".xterm-rows > div")].map((l) => (l.textContent ?? "").replace(/\u00a0/g, " ").trimEnd());
				while (rows.length && !rows[rows.length - 1]) rows.pop();
				out.push(`[${numberOf(el)}] terminal${el.contains(document.activeElement) ? " (HAS THE KEYBOARD)" : ""}`, ...rows.map((l) => `      $ ${l}`));
				return;
			}
			if (el.matches(PLACE) && onScreen(r)) {
				flush();
				const name = el.getAttribute("aria-label") || el.getAttribute("title") || "";
				if (name || el.matches("[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[role=alert],[role=status]")) out.push(`== ${el.getAttribute("role") ?? el.tagName.toLowerCase()}${name ? ` "${clean(name)}"` : ""}`);
			}
			if (el.matches(USABLE)) {
				if (!onScreen(r)) return;
				flush();
				const hidden = over(el);
				if (!hidden || el.matches("input")) {
					const title = el.getAttribute("title");
					const name = cut(nameOf(el) || clean(title ?? ""), 160);
					out.push(`[${numberOf(el)}] ${roleOf(el)} "${name}"${title && clean(title) !== name && clean(title).length < 160 ? ` {${clean(title)}}` : ""}${states(el)}`);
				}
				// A row with buttons of its own: they are reached as well.
				for (const inner of el.querySelectorAll(USABLE)) if (onScreen(box(inner)) && getComputedStyle(inner).visibility !== "hidden" && !over(inner)) walk(inner);
				return;
			}
			const block = BLOCK.test(style.display);
			if (block) flush();
			for (const child of el.childNodes) {
				if (child.nodeType === 3) {
					if (onScreen(r)) line += child.textContent ?? "";
				} else if (child.nodeType === 1) walk(child as Element);
			}
			if (block) flush();
			else line += " ";
		};
		walk(root);
		flush();
		return out.join("\n");
	};

	/** The element a person means: by its number, or by the words on it. */
	const find = (what: string): { x: number; y: number; says: string; dim: boolean } | { error: string } => {
		let el: Element | undefined;
		if (/^\d+$/.test(what)) {
			el = refs.get(Number(what));
			if (!el?.isConnected) return { error: `[${what}] is not on the page any more. Look again.` };
		} else {
			const wanted = clean(what).toLowerCase();
			const all = [...document.querySelectorAll(USABLE)].filter((e) => onScreen(box(e)) && getComputedStyle(e).visibility !== "hidden" && !over(e));
			const named = all.map((e) => ({ e, name: nameOf(e).toLowerCase(), title: clean(e.getAttribute("title") ?? "").toLowerCase() }));
			let hits = named.filter((n) => n.name === wanted || n.title === wanted);
			if (!hits.length) hits = named.filter((n) => n.name.includes(wanted) || n.title.includes(wanted));
			hits = hits.filter((h) => !hits.some((o) => o !== h && h.e.contains(o.e)));
			if (!hits.length) return { error: `Nothing in sight that can be clicked says "${what}".` };
			if (hits.length > 1) return { error: `${hits.length} things say "${what}": ${hits.slice(0, 8).map((h) => `[${numberOf(h.e)}] ${roleOf(h.e)} "${cut(nameOf(h.e), 50)}"`).join(", ")}. Click one by its number.` };
			el = hits[0]!.e;
		}
		if (!onScreen(box(el))) el.scrollIntoView({ block: "nearest" });
		const cover = over(el);
		const says = `${roleOf(el)} "${cut(nameOf(el), 80)}"`;
		if (cover) return { error: `${says} is covered by ${cover.tagName.toLowerCase()}.${String((cover as HTMLElement).className).split(" ")[0]} "${cut(clean((cover as HTMLElement).innerText ?? ""), 60)}".` };
		return { ...middle(el), says, dim: el.matches(":disabled") };
	};

	/** Takes one from a list that drops down. Its items are drawn by the system, where no mouse of a page reaches them. */
	const choose = (what: string, item: string): { says: string } | { error: string } => {
		const at = find(what);
		if ("error" in at) return at;
		const list = document.elementFromPoint(at.x, at.y)?.closest("select");
		if (!list) return { error: `${at.says} is no list that drops down. Click it.` };
		const found = [...list.options].find((o) => clean(o.text).toLowerCase() === clean(item).toLowerCase());
		if (!found) return { error: `${at.says} has no "${item}".` };
		list.focus();
		list.value = found.value;
		for (const type of ["input", "change"]) list.dispatchEvent(new Event(type, { bubbles: true }));
		return { says: `${at.says}: ${clean(found.text)}` };
	};

	/** Where the keyboard is and what stands in the way, in a line or two: said after every step. */
	const front = () => {
		const at = document.activeElement;
		const inside = at?.closest(".monaco-editor") ? "the code editor" : at?.closest(".cm-editor") ? "the document editor" : at?.closest(".xterm") ? "the terminal" : !at || at === document.body ? "nothing" : `${roleOf(at)} "${cut(nameOf(at), 60)}"`;
		const dialogs = [...document.querySelectorAll("[role=dialog],[role=alertdialog],[role=menu]")].filter((d) => !d.closest("[aria-hidden=true]") && onScreen(box(d))).map((d) => cut(clean(d.getAttribute("aria-label") || (d as HTMLElement).innerText), 120));
		const notices = [...document.querySelectorAll<HTMLElement>(".toast")].filter((t) => onScreen(box(t))).map((t) => `${t.classList.contains("error") ? "ERROR " : ""}${cut(clean(t.querySelector<HTMLElement>(".toast-text")?.innerText ?? t.innerText), 300)}`);
		const editors = [...document.querySelectorAll(".monaco-editor,.cm-editor")].filter((e) => onScreen(box(e)) && box(e).height > 60).length;
		return { keyboard: inside, dialogs, notices, editors, stood: stood.splice(0) };
	};

	const settle = (most: number) =>
		new Promise<number>((done) => {
			const began = performance.now();
			let last = began;
			const watch = new MutationObserver(() => (last = performance.now()));
			watch.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
			const timer = setInterval(() => {
				const now = performance.now();
				if (now - last < 160 && now - began < most) return;
				clearInterval(timer);
				watch.disconnect();
				done(Math.round(last - began));
			}, 40);
		});

	/** How long the window answered nothing, each time since `front` was last asked. From 0.1 s on a person notices. */
	const stood: number[] = [];
	/** When it was this script that kept it busy. */
	const own: [number, number][] = [];
	const timed = <A extends unknown[], R>(run: (...args: A) => R) => (...args: A): R => {
		const from = performance.now();
		try {
			return run(...args);
		} finally {
			own.push([from, performance.now()]);
		}
	};
	new PerformanceObserver((list) => {
		for (const { startTime, duration } of list.getEntries()) if (duration >= 100 && !own.some(([from, to]) => from < startTime + duration && to > startTime)) stood.push(Math.round(duration));
		own.splice(0, own.length - 20);
	}).observe({ type: "longtask" });

	return { look: timed(look), find: timed(find), choose: timed(choose), front, settle, text: timed(() => clean(document.body.innerText)) };
}

export const LOOK = inPage.toString();
