// What stands in place of the app when a view of it cannot be drawn. It is built element by element and changed by
// hand: what failed may be the very thing the views are drawn with, and the card then failed with them.
import { redactSecrets } from "../shared/redact";
import { notSavedText, reloadWithoutTabs, saveAllUnasked, unsavedPaths } from "./state";

const CARD: Record<string, string> = {
	display: "flex",
	"flex-direction": "column",
	"align-items": "flex-start",
	gap: "12px",
	padding: "24px",
	margin: "48px auto",
	"max-width": "560px",
	// The side panels' own colour, which every theme sets (`--panel` was never one: the card stayed dark
	// under the light themes' dark text, and could not be read).
	background: "var(--side-bg, #1e1e1e)",
	color: "var(--fg, #e0e0e0)",
	border: "1px solid var(--border, #3c3c3c)",
	"border-radius": "6px",
	"font-family": "var(--ui-font, system-ui, sans-serif)",
};
const TEXT = { margin: "0", "font-size": "13px", "white-space": "pre-wrap", "word-break": "break-word" };

export function errorCard(error: unknown, retry: () => void): HTMLElement {
	const make = <K extends keyof HTMLElementTagNameMap>(tag: K, style: Record<string, string>, text = "") => {
		const el = document.createElement(tag);
		for (const [name, value] of Object.entries(style)) el.style.setProperty(name, value);
		el.textContent = text;
		return el;
	};
	const button = (text: string, run: () => void) => {
		const el = make("button", {}, text);
		el.setAttribute("type", "button");
		el.addEventListener("click", run);
		return el;
	};
	const card = make("div", CARD);
	card.setAttribute("role", "alert");
	const message = redactSecrets(error instanceof Error ? error.message : String(error ?? "Unknown error"));
	// The documents are still held behind this card, so what is unsaved can be saved before a reload drops it.
	const unsaved = make("p", TEXT);
	// "Save all" answers on the card itself. The notices and the dialogs are part of what the card stands in
	// place of: a save that failed said nothing here, and a file that needs a question (changed on disk,
	// no name yet) asked it where nobody saw it, and the button never came back.
	const outcome = make("p", TEXT);
	outcome.setAttribute("role", "status");
	const saveAll = button("Save all", () => void saveAllHere());
	const show = (el: HTMLElement, on: boolean) => el.style.setProperty("display", on ? "" : "none");
	const refresh = () => {
		const open = unsavedPaths();
		const names = open.map((path) => path.split(/[\\/]/).pop()).join(", ");
		unsaved.textContent = `${open.length === 1 ? "1 file has" : `${open.length} files have`} unsaved changes (${names}). Reloading discards them.`;
		show(unsaved, open.length > 0);
		show(saveAll, open.length > 0);
		show(outcome, Boolean(outcome.textContent));
	};
	const saveAllHere = async () => {
		saveAll.disabled = true;
		saveAll.textContent = "Saving…";
		try {
			outcome.textContent = notSavedText(await saveAllUnasked()) || "All changes were saved.";
		} catch (e) {
			outcome.textContent = redactSecrets(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
		} finally {
			saveAll.disabled = false;
			saveAll.textContent = "Save all";
			refresh();
		}
	};
	const again = button("Try again", retry);
	again.className = "primary";
	const reload = button("Reload without reopening tabs", () => reloadWithoutTabs());
	reload.title = "Reloads with no tabs open, for when a reopened tab is what fails";
	const buttons = make("div", { display: "flex", "flex-wrap": "wrap", gap: "8px" });
	for (const each of [again, saveAll, button("Reload window", () => window.location.reload()), reload]) buttons.appendChild(each);
	const title = make("h2", { margin: "0", "font-size": "16px" }, "SSL Studio encountered a display error");
	for (const each of [title, make("p", { ...TEXT, opacity: "0.85" }, message), unsaved, outcome, buttons]) card.appendChild(each);
	refresh();
	return card;
}
