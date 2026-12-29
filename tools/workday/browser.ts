// A browser of its own for one working day, driven over the DevTools protocol: real keys and a real mouse, in a
// headless Chromium that no other day and no person is looking at. Nothing is installed for it: it uses a Chromium
// that is on the machine (WORKDAY_CHROME names one).
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LOOK } from "./look";

/** The newest headless Chromium that Playwright left here, else the system's own Chrome, or Edge, which Windows has. */
export function findChrome(): string {
	if (process.env.WORKDAY_CHROME) return process.env.WORKDAY_CHROME;
	const cache = join(homedir(), ".cache", "ms-playwright");
	const shells = existsSync(cache) ? readdirSync(cache).filter((n) => n.startsWith("chromium_headless_shell-")).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1])) : [];
	const places = shells.map((name) => join(cache, name, "chrome-headless-shell-linux64", "chrome-headless-shell"));
	if (process.platform === "win32")
		for (const program of ["Google\\Chrome\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe"])
			for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]) if (root) places.push(join(root, program));
	if (process.platform === "darwin") for (const name of ["Google Chrome", "Chromium", "Microsoft Edge"]) places.push(`/Applications/${name}.app/Contents/MacOS/${name}`);
	const system = places.find((path) => existsSync(path)) ?? ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"].map((n) => Bun.which(n)).find(Boolean);
	if (system) return system;
	throw new Error("No Chromium found. Name one in WORKDAY_CHROME.");
}

/**
 * A machine without a screen has no mouse either, as far as a browser on Linux can tell, and the page is then laid out for
 * fingers: what a row shows under the pointer is there all the time. These say that there is one, as on a person's machine.
 */
export const WITH_A_MOUSE = "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4";

type Key = { key: string; code: string; keyCode: number; text?: string };
const NAMED: Record<string, Key> = {
	enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
	tab: { key: "Tab", code: "Tab", keyCode: 9 },
	escape: { key: "Escape", code: "Escape", keyCode: 27 },
	esc: { key: "Escape", code: "Escape", keyCode: 27 },
	backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
	delete: { key: "Delete", code: "Delete", keyCode: 46 },
	space: { key: " ", code: "Space", keyCode: 32, text: " " },
	up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
	down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
	left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
	right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
	home: { key: "Home", code: "Home", keyCode: 36 },
	end: { key: "End", code: "End", keyCode: 35 },
	pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
	pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
};
for (let n = 1; n <= 12; n++) NAMED[`f${n}`] = { key: `F${n}`, code: `F${n}`, keyCode: 111 + n };

/** The keys of a US keyboard that are no letter and no digit: without Shift, with it, code, number. */
const SIGNS: [string, string, string, number][] = [
	["`", "~", "Backquote", 192], ["-", "_", "Minus", 189], ["=", "+", "Equal", 187], ["[", "{", "BracketLeft", 219],
	["]", "}", "BracketRight", 221], ["\\", "|", "Backslash", 220], [";", ":", "Semicolon", 186], ["'", '"', "Quote", 222],
	[",", "<", "Comma", 188], [".", ">", "Period", 190], ["/", "?", "Slash", 191],
];
const DIGITS = ")!@#$%^&*(";

/** The key that writes a character, and whether Shift is held for it. Null for one that is on no key here. */
export function keyFor(char: string): (Key & { shift: boolean }) | null {
	if (char === "\n") return { ...NAMED.enter!, shift: false };
	if (char === "\t") return { ...NAMED.tab!, shift: false };
	if (char === " ") return { ...NAMED.space!, shift: false };
	if (/^[a-z]$/i.test(char)) return { key: char, code: `Key${char.toUpperCase()}`, keyCode: char.toUpperCase().charCodeAt(0), text: char, shift: char !== char.toLowerCase() };
	if (/^\d$/.test(char)) return { key: char, code: `Digit${char}`, keyCode: 48 + Number(char), text: char, shift: false };
	const digit = DIGITS.indexOf(char);
	if (digit >= 0) return { key: char, code: `Digit${digit}`, keyCode: 48 + digit, text: char, shift: true };
	for (const [plain, shifted, code, keyCode] of SIGNS) if (char === plain || char === shifted) return { key: char, code, keyCode, text: char, shift: char === shifted };
	return null;
}

const MODIFIER: Record<string, number> = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, shift: 8 };

/** "ctrl+shift+p" as the key and the modifiers held for it. */
export function parseCombo(combo: string): { key: Key; modifiers: number } {
	const parts = combo === "+" ? ["+"] : combo.endsWith("++") ? [...combo.slice(0, -2).split("+"), "+"] : combo.split("+");
	const last = parts.pop()!;
	let modifiers = 0;
	for (const part of parts) {
		const bit = MODIFIER[part.trim().toLowerCase()];
		if (!bit) throw new Error(`"${part}" is not a modifier. Write keys as ctrl+shift+p, alt+up, f12, enter.`);
		modifiers |= bit;
	}
	const named = NAMED[last.toLowerCase()];
	const found = named ?? keyFor(last);
	if (!found) throw new Error(`"${last}" is not a key.`);
	if (!named && "shift" in found && found.shift) modifiers |= 8;
	// With Shift held a letter's key is the capital: some editors go by it.
	const key = modifiers & 8 && /^[a-z]$/.test(found.key) ? { ...found, key: found.key.toUpperCase() } : found;
	return { key: modifiers & ~8 ? { ...key, text: undefined } : key, modifiers };
}

export type Point = { x: number; y: number };
type Handler = (method: string, params: any) => void;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Browser {
	private next = 1;
	private waiting = new Map<number, { yes: (v: any) => void; no: (e: Error) => void }>();
	private mouse: Point = { x: 0, y: 0 };
	private constructor(private proc: Bun.Subprocess, private ws: WebSocket) {}

	static async open(url: string, profile: string, size: { width: number; height: number }, on: Handler): Promise<Browser> {
		// A browser that was here before leaves its number behind.
		const file = join(profile, "DevToolsActivePort");
		rmSync(file, { force: true });
		const proc = Bun.spawn([findChrome(), "--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`, `--window-size=${size.width},${size.height}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars=false", WITH_A_MOUSE, "about:blank"], { stdout: "ignore", stderr: "ignore" });
		let port = "";
		// Half a second here, and many on a machine that has just been started.
		for (let i = 0; i < 400 && !port && proc.exitCode === null; i++) {
			await sleep(100);
			if (existsSync(file)) port = readFileSync(file, "utf8").split("\n")[0]!.trim();
		}
		if (!port) throw new Error("The browser did not start.");
		const pages = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
		const ws = new WebSocket(pages.find((p) => p.type === "page")!.webSocketDebuggerUrl);
		await new Promise((yes, no) => ((ws.onopen = yes), (ws.onerror = no)));
		const me = new Browser(proc, ws);
		ws.onmessage = (event) => {
			const message = JSON.parse(String(event.data));
			if (message.id) {
				const call = me.waiting.get(message.id);
				me.waiting.delete(message.id);
				if (message.error) call?.no(new Error(message.error.message));
				else call?.yes(message.result);
			} else {
				if (message.method === "Page.javascriptDialogOpening") void me.send("Page.handleJavaScriptDialog", { accept: true });
				on(message.method, message.params);
			}
		};
		for (const domain of ["Page", "Runtime", "Network", "Log"]) await me.send(`${domain}.enable`);
		await me.send("Emulation.setFocusEmulationEnabled", { enabled: true });
		await me.size(size.width, size.height);
		await me.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }).catch(() => {});
		// What the app exports from a browser is a download: it lands beside the browser's folder, to be read.
		await me.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: join(profile, "..", "downloads") }).catch(() => {});
		await me.send("Page.navigate", { url });
		return me;
	}

	send(method: string, params: Record<string, unknown> = {}): Promise<any> {
		const id = this.next++;
		return new Promise((yes, no) => {
			this.waiting.set(id, { yes, no });
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}

	size(width: number, height: number) {
		return this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
	}
	theme(value: "light" | "dark") {
		return this.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
	}

	async evaluate<T>(expression: string): Promise<T> {
		const answer = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
		if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
		return answer.result.value as T;
	}
	/** One of the functions of look.ts, which are put into the page the first time they are needed. */
	page<T>(name: string, ...args: unknown[]): Promise<T> {
		return this.evaluate<T>(`(window.__workday ??= (${LOOK})()).${name}(...${JSON.stringify(args)})`);
	}

	/** Waits until the page has been still for a moment. Says how long that took. */
	async settle(most = 3000): Promise<number> {
		return this.page<number>("settle", most).catch(() => 0);
	}

	async move(to: Point) {
		this.mouse = to;
		await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...to });
	}
	/** `pause` is the time between the clicks of a double click: a hand takes about 200 ms, and the page may move in it. */
	async click(at: Point, how: { button?: "left" | "right"; count?: number; modifiers?: number; pause?: number } = {}) {
		const { button = "left", count = 1, modifiers = 0, pause = 0 } = how;
		await this.move(at);
		for (let n = 1; n <= count; n++) {
			if (n > 1 && pause) await sleep(pause);
			await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button, clickCount: n, modifiers });
			await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button, clickCount: n, modifiers });
		}
	}
	async drag(from: Point, to: Point) {
		await this.move(from);
		await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...from, button: "left", clickCount: 1 });
		for (let i = 1; i <= 8; i++) {
			await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8, button: "left", buttons: 1 });
			await sleep(20);
		}
		await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...to, button: "left", clickCount: 1 });
	}
	async wheel(by: number, at = this.mouse) {
		await this.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY: by });
	}

	private async press(key: Key, modifiers: number) {
		// On a Mac the browser's own edits hang on the system's menu, which a page without a window does not have: they are named.
		const edit = process.platform === "darwin" && modifiers & 4 ? { a: "selectAll", c: "copy", v: "paste", x: "cut", z: modifiers & 8 ? "redo" : "undo" }[key.key.toLowerCase()] : undefined;
		const common = { key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, nativeVirtualKeyCode: key.keyCode, modifiers, ...(edit ? { commands: [edit] } : {}) };
		await this.send("Input.dispatchKeyEvent", { type: key.text ? "keyDown" : "rawKeyDown", ...common, ...(key.text ? { text: key.text } : {}) });
		await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
	}
	async combo(combo: string) {
		const { key, modifiers } = parseCombo(combo);
		await this.press(key, modifiers);
	}
	/** Typed a key at a time, as a person does, so that what the editor does while typing happens. */
	async type(text: string, pause = 6) {
		for (const char of text) {
			const key = keyFor(char);
			if (key) await this.press(key, key.shift ? 8 : 0);
			else await this.send("Input.insertText", { text: char });
			await sleep(pause);
		}
	}
	async paste(text: string) {
		await this.evaluate(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
		await this.combo("ctrl+v");
	}
	async shot(): Promise<Buffer> {
		return Buffer.from((await this.send("Page.captureScreenshot", { format: "png" })).data, "base64");
	}
	close() {
		try {
			this.ws.close();
		} catch {
			// Closed already.
		}
		this.proc.kill();
	}
}
