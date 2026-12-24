// What the window shows from its first moment, while the app is still being read: its frame, in the colours it was last
// used in, as VS Code does. Empty and white, a start is a flash in a dark room and looks longer than it is.
const KEY = "ssl-studio:first-look";

/** The colours of the frame: its tray, a panel, and a panel's edge. */
export type FirstLook = { tray: string; panel: string; line: string; dark: boolean };

const colour = (v: unknown): v is string => typeof v === "string" && /^(#[0-9a-f]{3,8}|(rgba?|oklch|oklab|color)\([\w\s.,%/-]+\))$/i.test(v);

export function keepFirstLook(look: FirstLook, store: Pick<Storage, "setItem"> | undefined = globalThis.localStorage): void {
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
