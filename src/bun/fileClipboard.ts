// The files on the system's clipboard: what File Explorer, Finder or a Linux file manager put there when a file is
// copied, and what they paste. A file there is its path, in a form of each system's own. Only the desktop app asks
// (index.ts); a page in a browser has no business with it. The HTML of what was copied is read here too: Electrobun
// gives the text only.
import { fileURLToPath, pathToFileURL } from "node:url";

export type FileClipboard = {
	/** The files that were copied last, by whole path: none when something else was; null when the system cannot be asked. */
	read(): Promise<string[] | null>;
	/** Puts files there to be pasted as a copy. False when that could not be done. */
	write(paths: string[]): Promise<boolean>;
	/** What was copied as a page has it, empty where it is there as text only. */
	html(): Promise<string>;
};

/** Windows' DROPFILES: where the names start, that they are UTF-16, then each name with a zero after it and one more at the end. */
export function dropFiles(paths: string[]): Buffer {
	const head = Buffer.alloc(20);
	head.writeUInt32LE(20, 0);
	head.writeUInt32LE(1, 16);
	return Buffer.concat([head, Buffer.from(`${paths.join("\0")}\0\0`, "utf16le")]);
}

/** The files in a list of addresses, one to a line, as Linux's file managers write them. Addresses of anything else are left out. */
export function filesInUriList(text: string): string[] {
	return text.split(/\r?\n/).flatMap((line) => {
		if (!line.startsWith("file://")) return [];
		try {
			return [fileURLToPath(line.trim())];
		} catch {
			return [];
		}
	});
}

/** The part of Windows' "HTML Format" that was copied. Its head says where that begins and ends, in bytes. */
export function htmlFragment(data: Uint8Array): string {
	const head = Buffer.from(data.subarray(0, 400)).toString("latin1");
	const [from, to] = ["StartFragment", "EndFragment"].map((name) => Number(new RegExp(`^${name}:(\\d+)`, "m").exec(head)?.[1] ?? Number.NaN)) as [number, number];
	return from >= 0 && to >= from && to <= data.length ? Buffer.from(data.subarray(from, to)).toString("utf8") : "";
}

async function windowsClipboard(): Promise<FileClipboard> {
	const { dlopen, ptr, toArrayBuffer } = await import("bun:ffi");
	const { symbols: user } = dlopen("user32.dll", {
		OpenClipboard: { args: ["u64"], returns: "i32" },
		CloseClipboard: { args: [], returns: "i32" },
		EmptyClipboard: { args: [], returns: "i32" },
		GetClipboardData: { args: ["u32"], returns: "u64" },
		SetClipboardData: { args: ["u32", "u64"], returns: "u64" },
		RegisterClipboardFormatW: { args: ["ptr"], returns: "u32" },
	});
	const { symbols: shell } = dlopen("shell32.dll", { DragQueryFileW: { args: ["u64", "u32", "ptr", "u32"], returns: "u32" } });
	const { symbols: kernel } = dlopen("kernel32.dll", {
		GlobalAlloc: { args: ["u32", "u64"], returns: "u64" },
		GlobalFree: { args: ["u64"], returns: "u64" },
		GlobalLock: { args: ["u64"], returns: "u64" },
		GlobalUnlock: { args: ["u64"], returns: "i32" },
		GlobalSize: { args: ["u64"], returns: "u64" },
		RtlMoveMemory: { args: ["u64", "ptr", "u64"], returns: "void" },
	});
	const HDROP = 15;
	const MOVEABLE = 2;
	const HTML = user.RegisterClipboardFormatW(ptr(Buffer.from("HTML Format\0", "utf16le")));
	/** Another program may have the clipboard open for a moment: it is asked again, for up to a quarter of a second. */
	const opened = async <T>(work: () => T): Promise<T | null> => {
		for (let attempt = 0; attempt < 10; attempt++) {
			if (user.OpenClipboard(0n)) {
				try {
					return work();
				} finally {
					user.CloseClipboard();
				}
			}
			await Bun.sleep(25);
		}
		return null;
	};
	return {
		read: () =>
			opened(() => {
				const drop = user.GetClipboardData(HDROP);
				if (!drop) return [];
				const count = shell.DragQueryFileW(drop, 0xffffffff, null, 0);
				return Array.from({ length: count }, (_, at) => {
					const length = shell.DragQueryFileW(drop, at, null, 0);
					const name = Buffer.alloc((length + 1) * 2);
					shell.DragQueryFileW(drop, at, ptr(name), length + 1);
					return name.toString("utf16le", 0, length * 2);
				});
			}),
		write: async (paths) => {
			const data = dropFiles(paths);
			const memory = kernel.GlobalAlloc(MOVEABLE, BigInt(data.length));
			if (!memory) return false;
			const at = kernel.GlobalLock(memory);
			if (at) {
				kernel.RtlMoveMemory(at, ptr(data), BigInt(data.length));
				kernel.GlobalUnlock(memory);
			}
			// The system owns the memory once it has taken it, and only then.
			const taken = at ? await opened(() => Boolean(user.EmptyClipboard() && user.SetClipboardData(HDROP, memory))) : false;
			if (!taken) kernel.GlobalFree(memory);
			return Boolean(taken);
		},
		html: async () =>
			(await opened(() => {
				const memory = user.GetClipboardData(HTML);
				const at = memory && kernel.GlobalLock(memory);
				if (!at) return "";
				try {
					return htmlFragment(new Uint8Array(toArrayBuffer(Number(at) as Parameters<typeof toArrayBuffer>[0], 0, Number(kernel.GlobalSize(memory)))));
				} finally {
					kernel.GlobalUnlock(memory);
				}
			})) ?? "",
	};
}

/** Runs a program and gives what it said; null when it is not there or takes too long. */
async function said(cmd: string[], input?: string): Promise<{ code: number; out: string } | null> {
	try {
		const proc = Bun.spawn(cmd, { stdin: input === undefined ? "ignore" : new Blob([input]), stdout: input === undefined ? "pipe" : "ignore", stderr: "ignore", timeout: 3000 });
		const out = proc.stdout ? await new Response(proc.stdout).text() : "";
		return { code: await proc.exited, out };
	} catch {
		return null;
	}
}

const MAC_READ = `ObjC.import("AppKit");
function run() {
	const out = [], items = $.NSPasteboard.generalPasteboard.pasteboardItems;
	for (let i = 0; i < (items.isNil() ? 0 : Number(items.count)); i++) {
		const at = items.objectAtIndex(i).stringForType("public.file-url");
		if (!at.isNil()) out.push(ObjC.unwrap($.NSURL.URLWithString(at).filePathURL.path));
	}
	return JSON.stringify(out.filter(Boolean));
}`;
const MAC_WRITE = `ObjC.import("AppKit");
function run(paths) {
	const board = $.NSPasteboard.generalPasteboard, all = $.NSMutableArray.array;
	board.clearContents;
	paths.forEach((path) => all.addObject($.NSURL.fileURLWithPath(path)));
	return board.writeObjects(all) ? "yes" : "no";
}`;

const MAC_HTML = `ObjC.import("AppKit");
function run() {
	const at = $.NSPasteboard.generalPasteboard.stringForType("public.html");
	return at.isNil() ? "" : ObjC.unwrap(at);
}`;

/** What a program printed that was asked for a page's HTML. Some give it in UTF-16, which is not read. */
const asHtml = (ran: { code: number; out: string } | null) => (ran?.code === 0 && !ran.out.includes("\0") ? ran.out : "");

const macClipboard: FileClipboard = {
	read: async () => {
		const ran = await said(["osascript", "-l", "JavaScript", "-e", MAC_READ]);
		if (!ran || ran.code !== 0) return null;
		try {
			return JSON.parse(ran.out) as string[];
		} catch {
			return null;
		}
	},
	write: async (paths) => (await said(["osascript", "-l", "JavaScript", "-e", MAC_WRITE, ...paths]))?.out.trim() === "yes",
	html: async () => asHtml(await said(["osascript", "-l", "JavaScript", "-e", MAC_HTML])).trimEnd(),
};

/** Linux has no one way to it: `wl-clipboard` on Wayland and `xclip` on X11, where one is installed. */
function linuxClipboard(env: Record<string, string | undefined> = process.env): FileClipboard | null {
	const wayland = Boolean(env.WAYLAND_DISPLAY) && Bun.which("wl-paste") && Bun.which("wl-copy");
	if (!wayland && !(env.DISPLAY && Bun.which("xclip"))) return null;
	const ask = (type: string) => said(wayland ? ["wl-paste", "--no-newline", "--type", type] : ["xclip", "-selection", "clipboard", "-o", "-t", type]);
	return {
		read: async () => {
			for (const type of ["text/uri-list", "x-special/gnome-copied-files"]) {
				const ran = await ask(type);
				if (!ran) return null;
				const files = ran.code === 0 ? filesInUriList(ran.out) : [];
				if (files.length) return files;
			}
			return [];
		},
		write: async (paths) => {
			const list = paths.map((path) => `${pathToFileURL(path).href}\r\n`).join("");
			return (await said(wayland ? ["wl-copy", "--type", "text/uri-list"] : ["xclip", "-selection", "clipboard", "-i", "-t", "text/uri-list"], list))?.code === 0;
		},
		html: async () => asHtml(await ask("text/html")),
	};
}

/** The clipboard of the system the app runs on; one that has nothing to say where there is no way to ask. */
export function systemFileClipboard(platform: NodeJS.Platform = process.platform): FileClipboard {
	let found: Promise<FileClipboard | null> | undefined;
	const clipboard = () => (found ??= platform === "win32" ? windowsClipboard().catch(() => null) : Promise.resolve(platform === "darwin" ? macClipboard : linuxClipboard()));
	return {
		read: async () => (await clipboard())?.read().catch(() => null) ?? null,
		write: async (paths) => (await (await clipboard())?.write(paths).catch(() => false)) ?? false,
		html: async () => (await (await clipboard())?.html().catch(() => "")) ?? "",
	};
}
