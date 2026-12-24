// What the app's window needs on Linux that the framework does not do: the keyboard given to the page.
//
// GTK keeps, for each window, the part of it that takes keys. The framework never names one, so the window came up in
// front with the keyboard and no key did anything until the page was clicked. The page cannot ask for it itself:
// WebKit does nothing on `window.focus()` here. Once the page has it, GTK gives it back after every switch of window.
import type { Pointer } from "bun:ffi";

/** What is asked of GTK, so that the rule can be tested anywhere. A part of a window is a number; 0 is none. */
export type Gtk = {
	/** The part of the window that takes keys. */
	focused(window: number): number;
	children(part: number): number[];
	/** Whether this is the browser part that shows the page. */
	isPage(part: number): boolean;
	give(page: number): void;
};

/** Gives the page the keyboard when nothing in its window has it. True when it did. */
export function handKeyboardToGtkPage(on: Gtk, window: number): boolean {
	if (!window || on.focused(window)) return false;
	const seek = (part: number, depth: number): number => {
		if (on.isPage(part)) return part;
		if (!depth) return 0;
		for (const child of on.children(part)) {
			const found = seek(child, depth - 1);
			if (found) return found;
		}
		return 0;
	};
	const page = seek(window, 6);
	if (page) on.give(page);
	return page !== 0;
}

/** GTK itself, or null anywhere else. */
export async function linuxGtk(platform: NodeJS.Platform = process.platform): Promise<Gtk | null> {
	if (platform !== "linux") return null;
	const { dlopen, read } = await import("bun:ffi");
	const { symbols: gtk } = dlopen("libgtk-3.so.0", {
		gtk_window_get_focus: { args: ["ptr"], returns: "ptr" },
		gtk_container_get_type: { args: [], returns: "u64" },
		gtk_container_get_children: { args: ["ptr"], returns: "ptr" },
		gtk_widget_grab_focus: { args: ["ptr"], returns: "void" },
		gtk_false: { args: [], returns: "i32" },
	});
	const { symbols: gobject } = dlopen("libgobject-2.0.so.0", {
		g_type_check_instance_is_a: { args: ["ptr", "u64"], returns: "i32" },
		g_type_from_name: { args: ["cstring"], returns: "u64" },
	});
	const { symbols: glib } = dlopen("libglib-2.0.so.0", {
		g_idle_add_full: { args: ["i32", "ptr", "ptr", "ptr"], returns: "u32" },
		g_list_free: { args: ["ptr"], returns: "void" },
	});
	const at = (part: number) => part as Pointer;
	// Where the two are that GTK is given to call. Bun has it on every function it loads, and its types do not say so.
	const address = (loaded: unknown) => (loaded as { ptr?: Pointer }).ptr ?? null;
	const nothing = address(gtk.gtk_false);
	const grab = address(gtk.gtk_widget_grab_focus);
	if (!nothing || !grab) return null;
	const isA = (part: number, type: number | bigint) => Boolean(type) && gobject.g_type_check_instance_is_a(at(part), BigInt(type)) !== 0;
	const webView = Buffer.from("WebKitWebView\0");
	return {
		focused: (window) => Number(gtk.gtk_window_get_focus(at(window)) ?? 0),
		children(part) {
			if (!isA(part, gtk.gtk_container_get_type())) return [];
			// A GList: the part, then the next of the list.
			const list = gtk.gtk_container_get_children(at(part));
			const found: number[] = [];
			for (let each = Number(list ?? 0); each; each = read.ptr(at(each), 8)) found.push(read.ptr(at(each), 0));
			if (list) glib.g_list_free(list);
			return found;
		},
		isPage: (part) => isA(part, gobject.g_type_from_name(webView)),
		give(page) {
			// GTK changes its windows on its own thread only, and this is another. It is left a task that does nothing,
			// and gives the keyboard as that task is put away: once, and on GTK's thread.
			glib.g_idle_add_full(200, nothing, at(page), grab);
		},
	};
}
