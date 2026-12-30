// What the app's window needs on Windows that the framework does not do: the keyboard handed to the page, and an icon.
//
// The window and the page in it are two windows to Windows: ours, and the browser's inside it. A switch back with
// Alt+Tab, and the start of the app, give the keyboard to the outer one, and it stays there: what was typed went
// nowhere until the page was clicked. The framework has no call that passes it on, so Windows is asked itself.
//
// The program's file carries the icon, and the window does not: its title bar showed the one Windows has for a window
// without any, and the taskbar whichever it remembered for the file.
import { windowColour } from "../shared/firstLook";

/** What is asked of Windows, so that the rule can be tested anywhere. A window is a number; 0 is none. */
export type Windowing = {
	/** The window in front, when it is this program's own. */
	front(): number;
	/** The window that has the keyboard. */
	focused(): number;
	/** The browser's window inside `window`: the one that takes keys. */
	pageOf(window: number): number;
	give(page: number): void;
	/** Puts the icon in the file on every window of this program. */
	dress(icon: string): void;
	/** Lets another program's window come to the front. Windows allows that only by leave of the program that is there. */
	letFront(): void;
	/** Tells the system's browser part which colour an empty page has. It is asked for as a page is made, so before that. */
	emptyPage(colour: string): void;
	/** Puts a colour under this program's windows, which are white until something is drawn in them. */
	under(blueGreenRed: number): void;
};

/**
 * Makes a window with the tray's colour in it from its first moment: white, it is a flash in a dark room (ADR 0136).
 * Whatever fails here, the window is made, and shown as it always was.
 */
export function openInColour<W>(on: Pick<Windowing, "emptyPage" | "under"> | null, tray: string | null, make: () => W): W {
	const colour = windowColour(tray);
	const safely = (put: () => void) => {
		try {
			if (on && colour) put();
		} catch {
			// White for a moment, then.
		}
	};
	const hex = (each: number) => each.toString(16).padStart(2, "0");
	safely(() => on!.emptyPage(`0xff${colour!.map(hex).join("")}`));
	const window = make();
	safely(() => on!.under(colour![0] | (colour![1] << 8) | (colour![2] << 16)));
	return window;
}

/** Gives the page the keyboard when the window around it has it. True when it did. */
export function handKeyboardToPage(on: Windowing): boolean {
	const window = on.front();
	if (!window) return false;
	// The page has it already, or something else of ours does, such as a file dialog. As the app starts, nothing has.
	const focused = on.focused();
	if (focused && focused !== window) return false;
	const page = on.pageOf(window);
	if (!page) return false;
	on.give(page);
	return true;
}

/** Windows itself, or null anywhere else. */
export async function windowsWindowing(platform: NodeJS.Platform = process.platform): Promise<Windowing | null> {
	if (platform !== "win32") return null;
	const { dlopen, ptr } = await import("bun:ffi");
	const { symbols: user } = dlopen("user32.dll", {
		GetForegroundWindow: { args: [], returns: "u64" },
		GetWindowThreadProcessId: { args: ["u64", "ptr"], returns: "u32" },
		GetGUIThreadInfo: { args: ["u32", "ptr"], returns: "i32" },
		FindWindowExW: { args: ["u64", "u64", "ptr", "ptr"], returns: "u64" },
		AttachThreadInput: { args: ["u32", "u32", "i32"], returns: "i32" },
		SetFocus: { args: ["u64"], returns: "u64" },
		LoadImageW: { args: ["u64", "ptr", "u32", "i32", "i32", "u32"], returns: "u64" },
		GetSystemMetrics: { args: ["i32"], returns: "i32" },
		AllowSetForegroundWindow: { args: ["u32"], returns: "i32" },
		SetClassLongPtrW: { args: ["u64", "i32", "u64"], returns: "u64" },
		InvalidateRect: { args: ["u64", "ptr", "i32"], returns: "i32" },
		PostMessageW: { args: ["u64", "u32", "u64", "u64"], returns: "i32" },
	});
	const { symbols: kernel } = dlopen("kernel32.dll", {
		GetCurrentThreadId: { args: [], returns: "u32" },
		SetEnvironmentVariableW: { args: ["ptr", "ptr"], returns: "i32" },
	});
	const { symbols: drawing } = dlopen("gdi32.dll", { CreateSolidBrush: { args: ["u32"], returns: "u64" } });
	const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");
	const outer = wide("Chrome_WidgetWin_0");
	const inner = wide("Chrome_WidgetWin_1");
	const frame = wide("BasicWindowClass");
	const pid = new Uint32Array(1);
	const threadOf = (window: number) => user.GetWindowThreadProcessId(BigInt(window), ptr(pid));
	const child = (parent: number, name: Buffer) => Number(user.FindWindowExW(BigInt(parent), 0n, ptr(name), null));
	/** Every window of this program that the framework made. */
	const ours = () => {
		const all: number[] = [];
		for (let window = child(0, frame); window; window = Number(user.FindWindowExW(0n, BigInt(window), ptr(frame), null))) {
			threadOf(window);
			if (pid[0] === process.pid) all.push(window);
		}
		return all;
	};
	return {
		front() {
			const window = Number(user.GetForegroundWindow());
			return window && threadOf(window) && pid[0] === process.pid ? window : 0;
		},
		focused() {
			// GUITHREADINFO on 64 bits: its size, flags, then the active window and the one with the keyboard.
			const info = Buffer.alloc(72);
			info.writeUInt32LE(info.length, 0);
			return user.GetGUIThreadInfo(0, ptr(info)) ? Number(info.readBigUInt64LE(16)) : 0;
		},
		pageOf(window) {
			// The browser's window may sit in one of the framework's own.
			const seek = (parent: number, depth: number): number => {
				const host = child(parent, outer);
				if (host) return child(host, inner) || host;
				if (!depth) return 0;
				for (let next = Number(user.FindWindowExW(BigInt(parent), 0n, null, null)); next; next = Number(user.FindWindowExW(BigInt(parent), BigInt(next), null, null))) {
					const found = seek(next, depth - 1);
					if (found) return found;
				}
				return 0;
			};
			return seek(window, 3);
		},
		give(page) {
			// The keyboard is given within one thread's windows: this one joins the page's for as long as that takes.
			const mine = kernel.GetCurrentThreadId();
			const theirs = threadOf(page);
			const joined = mine !== theirs && user.AttachThreadInput(mine, theirs, 1) !== 0;
			try {
				user.SetFocus(BigInt(page));
			} finally {
				if (joined) user.AttachThreadInput(mine, theirs, 0);
			}
		},
		letFront() {
			// Any program: which one has the folder is not known here, and the leave ends with the next key or click.
			user.AllowSetForegroundWindow(0xffffffff);
		},
		dress(icon) {
			const file = wide(icon);
			// The small one is the title bar's, the large one the taskbar's and Alt+Tab's.
			const sizes = [[0, 49], [1, 11]] as const;
			const loaded = sizes.map(([which, metric]) => {
				const size = user.GetSystemMetrics(metric);
				return [which, user.LoadImageW(0n, ptr(file), 1, size, size, 0x10)] as const;
			});
			for (const window of ours()) for (const [which, image] of loaded) if (image) user.PostMessageW(BigInt(window), 0x80, BigInt(which), image);
		},
		emptyPage(colour) {
			// Set with Windows itself: what a program puts in its own copy of the environment does not reach the browser part.
			const name = wide("WEBVIEW2_DEFAULT_BACKGROUND_COLOR");
			const value = wide(colour);
			kernel.SetEnvironmentVariableW(ptr(name), ptr(value));
		},
		under(blueGreenRed) {
			const brush = drawing.CreateSolidBrush(blueGreenRed);
			if (!brush) return;
			// The brush is the class's (-10 is GCLP_HBRBACKGROUND), so that one is put for all, and is Windows' to take away.
			for (const window of ours()) {
				user.SetClassLongPtrW(BigInt(window), -10, brush);
				user.InvalidateRect(BigInt(window), null, 1);
			}
		},
	};
}
