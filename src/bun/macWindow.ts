// What the app's window needs on a Mac that the framework does not do: its title set without waiting for it.
//
// macOS changes a window on the program's main thread only, and the framework waits there until it is done. The
// backend is one thread for everything, so until then no file was read, no document saved and nothing listed: on a
// Mac of GitHub's a new title took over a minute at times, and every question of the page waited with it.
import type { Pointer } from "bun:ffi";

/** What is asked of macOS, so that the rule can be tested anywhere. An object is a number; 0 is none. */
export type Cocoa = {
	/** A string of the system's, ours to let go. 0 when it cannot be made. */
	text(value: string): number;
	/** Leaves the main thread the task of giving the window this title, and comes back at once. The task holds both. */
	leaveTitle(window: number, title: number): void;
	letGo(object: number): void;
	/** The title the window has now. */
	title(window: number): string;
};

/** Gives the window a title without waiting for it. False when there is no window, or no such text. */
export function titleLater(on: Cocoa, window: number, text: string): boolean {
	if (!window) return false;
	const title = on.text(text);
	if (!title) return false;
	try {
		on.leaveTitle(window, title);
	} finally {
		on.letGo(title);
	}
	return true;
}

/** macOS itself, or null anywhere else. */
export async function macCocoa(platform: NodeJS.Platform = process.platform): Promise<Cocoa | null> {
	if (platform !== "darwin") return null;
	const { CString, dlopen } = await import("bun:ffi");
	// Strings come with this, and it is not there yet when the app has only begun: without it there is no way but the framework's.
	dlopen("/System/Library/Frameworks/Foundation.framework/Foundation", { NSStringFromClass: { args: ["ptr"], returns: "ptr" } });
	const OBJC = "/usr/lib/libobjc.A.dylib";
	const { symbols: objc } = dlopen(OBJC, { objc_getClass: { args: ["ptr"], returns: "ptr" }, sel_registerName: { args: ["ptr"], returns: "ptr" } });
	// One function of the system's, called with what each message takes.
	const { objc_msgSend: say } = dlopen(OBJC, { objc_msgSend: { args: ["ptr", "ptr"], returns: "ptr" } }).symbols;
	const { objc_msgSend: sayWith } = dlopen(OBJC, { objc_msgSend: { args: ["ptr", "ptr", "ptr"], returns: "ptr" } }).symbols;
	const { objc_msgSend: leave } = dlopen(OBJC, { objc_msgSend: { args: ["ptr", "ptr", "ptr", "ptr", "bool"], returns: "void" } }).symbols;
	const at = (object: number) => object as Pointer;
	const named = (name: string) => Buffer.from(`${name}\0`);
	const message = (name: string) => objc.sel_registerName(named(name));
	const strings = objc.objc_getClass(named("NSString"));
	const [alloc, init, release, setTitle, title, utf8, onMain] = ["alloc", "initWithUTF8String:", "release", "setTitle:", "title", "UTF8String", "performSelectorOnMainThread:withObject:waitUntilDone:"].map(message);
	if (!strings || !alloc || !init || !release || !setTitle || !title || !utf8 || !onMain) return null;
	return {
		text: (value) => Number(sayWith(say(strings, alloc), init, Buffer.from(`${value.replaceAll("\0", "")}\0`)) ?? 0),
		leaveTitle: (window, text) => leave(at(window), onMain, setTitle, at(text), false),
		letGo: (object) => void say(at(object), release),
		title(window) {
			const text = say(at(window), title);
			const bytes = text && say(text, utf8);
			return bytes ? String(new CString(bytes)) : "";
		},
	};
}
