// Reading the clipboard for a menu's Paste. The key needs none of this: the web view pastes by itself.
import { notify } from "./state";

/** What the clipboard holds, with the HTML of what was copied from a page or a document. Null where it may not be read. */
export async function readClipboard(plainOnly = false): Promise<{ plain: string; html: string } | null> {
	let plain: string | null = null;
	let html = "";
	if (!plainOnly && typeof navigator.clipboard?.read === "function") {
		try {
			for (const item of await navigator.clipboard.read()) {
				if (plain === null && item.types.includes("text/plain")) plain = await (await item.getType("text/plain")).text();
				if (!html && item.types.includes("text/html")) html = await (await item.getType("text/html")).text();
			}
		} catch {
			// Refused or not there: what follows may still be allowed.
		}
	}
	plain ??= (await navigator.clipboard?.readText().catch(() => null)) ?? null;
	return plain === null ? null : { plain, html };
}

/** Pastes into a text box as its key does: a table's cell puts a copied grid into the cells, a callout makes Markdown of a page. */
export async function pasteIntoBox(box: HTMLElement) {
	const held = await readClipboard();
	// Refused: said, since a menu entry that does nothing looks broken. The key still pastes.
	if (!held) return notify("This window was not allowed to read the clipboard. Paste with the keyboard.");
	if (!box.isConnected) return;
	box.focus();
	const data = new DataTransfer();
	data.setData("text/plain", held.plain);
	if (held.html) data.setData("text/html", held.html);
	if (box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))) document.execCommand("insertText", false, held.plain);
}
