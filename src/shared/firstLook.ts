// What the window shows from its first moment, while the app is still being read: its frame, in the colours it was last
// used in, as VS Code does. Empty and white, a start is a flash in a dark room and looks longer than it is.
const KEY = "ssl-studio:first-look";

/** The colours of the frame: its tray, a panel, and a panel's edge. */
export type FirstLook = { tray: string; panel: string; line: string; dark: boolean };

const colour = (v: unknown): v is string => typeof v === "string" && /^(#[0-9a-f]{3,8}|(rgba?|oklch|oklab|color)\([\w\s.,%/-]+\))$/i.test(v);

let toldTray = "";
let tell: ((tray: string) => void) | undefined;
/** Who else is told the colour of the tray: the desktop app, whose window is there before any page is (ADR 0136). */
export const tellTrayTo = (hear: ((tray: string) => void) | undefined) => ((toldTray = ""), (tell = hear));

/** A colour as Windows takes it for a window, red first, or null for what is none. It has no use for an opacity. */
export function windowColour(value: unknown): [red: number, green: number, blue: number] | null {
	const hex = typeof value === "string" && /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value)?.[1];
	return hex ? [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as [number, number, number] : null;
}

export function keepFirstLook(look: FirstLook, store: Pick<Storage, "setItem"> | undefined = globalThis.localStorage): void {
	if (tell && look.tray !== toldTray && windowColour(look.tray)) tell((toldTray = look.tray));
	try {
		if ([look.tray, look.panel, look.line].every(colour)) store?.setItem(KEY, JSON.stringify(look));
	} catch {
		// Without it the next start takes the colours of the system's light or dark look.
	}
}

/**
 * Run by the desktop app's window before the page: the page's own code comes too late, and is what is waited for. The
 * browser's page has no such place, and takes the system's look.
 */
export const FIRST_LOOK_SCRIPT = `(() => {
	try {
		const look = JSON.parse(localStorage.getItem(${JSON.stringify(KEY)}));
		if (!look) return;
		const put = () => {
			const root = document.documentElement;
			if (!root) return false;
			for (const name of ["tray", "panel", "line"]) root.style.setProperty("--first-" + name, look[name]);
			root.style.colorScheme = look.dark ? "dark" : "light";
			return true;
		};
		if (!put()) new MutationObserver((_, seen) => put() && seen.disconnect()).observe(document, { childList: true });
	} catch {}
})();`;
