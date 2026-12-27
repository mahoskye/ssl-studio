// The clipboard as the page sees it in the desktop app.
import type { BackendApi } from "../shared/protocol";

/**
 * In the desktop app its own process reads the clipboard, whoever in the page asks: a menu, the terminal, a template or
 * the code editor's own Paste. Asked by the page, Windows opened a box about "additional permissions" that did not say
 * what for, and nothing was pasted until it was answered (ADR 0101).
 */
export function readThroughTheApp(page: Navigator, app: Pick<BackendApi, "clipboardHeld">) {
	if (!page.clipboard) return;
	const held = async (withHtml: boolean) => {
		const all = await app.clipboardHeld(withHtml);
		if (!all) throw new Error("The clipboard cannot be read.");
		return all;
	};
	const read = async () => {
		const { plain, html } = await held(true);
		const parts = new Map([["text/plain", plain], ["text/html", html]].filter(([, text]) => text) as [string, string][]);
		return [{ types: [...parts.keys()], getType: async (type: string) => new Blob([parts.get(type) ?? ""], { type }) }];
	};
	Object.defineProperties(page.clipboard, {
		readText: { configurable: true, value: async () => (await held(false)).plain },
		read: { configurable: true, value: read },
	});
}
