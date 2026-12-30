// Where the main window opens: where it was left, or the first time 1400 by 900 near the top left, made to fit the
// screen's work area (without the taskbar or dock) on smaller screens.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dirs } from "./paths";
import { windowColour } from "../shared/firstLook";
import { atomicWrite } from "./settings";

export type Rect = { x: number; y: number; width: number; height: number };

const WANTED = { width: 1400, height: 900, x: 80, y: 60 };

export function fitWindow(workArea: Rect): Rect {
	// An unknown screen reports an empty or non-finite work area: keep the wanted frame.
	if (!workArea || ![workArea.x, workArea.y, workArea.width, workArea.height].every(Number.isFinite) || workArea.width <= 0 || workArea.height <= 0) {
		return { ...WANTED };
	}
	const width = Math.min(WANTED.width, workArea.width);
	const height = Math.min(WANTED.height, workArea.height);
	return {
		width,
		height,
		x: workArea.x + Math.min(WANTED.x, workArea.width - width),
		y: workArea.y + Math.min(WANTED.y, workArea.height - height),
	};
}

/** A window as it was left. The frame is the one it has when it does not fill the screen. */
export type LeftWindow = { frame: Rect; maximized: boolean };

const number = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/**
 * Where a window that was left opens, or null when it could not be reached there: a second screen that is no longer
 * connected, or a file that says nothing sensible. Its top edge, which it is moved by, has to be on a screen.
 */
export function frameAsLeft(left: unknown, workAreas: readonly Rect[]): LeftWindow | null {
	const { frame, maximized } = (left ?? {}) as Partial<LeftWindow>;
	if (!frame || ![frame.x, frame.y, frame.width, frame.height].every(number) || frame.width < 400 || frame.height < 300) return null;
	const area = workAreas.find(
		(each) => frame.y >= each.y - 8 && frame.y + 40 <= each.y + each.height && Math.min(frame.x + frame.width, each.x + each.width) - Math.max(frame.x, each.x) >= 160,
	);
	if (!area) return null;
	const { x, y, width, height } = frame;
	return { frame: { x, y, width: Math.min(width, area.width + 16), height: Math.min(height, area.height + 16) }, maximized: maximized === true };
}

const leftFile = () => join(dirs.state, "window.json");

export function readLeftWindow(): unknown {
	try {
		return JSON.parse(readFileSync(leftFile(), "utf8"));
	} catch {
		return null;
	}
}

const trayFile = () => join(dirs.state, "window-colour.json");

/** The colour the window was last drawn on, for the moment before there is a page in it (ADR 0136). */
export function readWindowColour(): string | null {
	try {
		const { tray } = JSON.parse(readFileSync(trayFile(), "utf8"));
		return windowColour(tray) ? tray : null;
	} catch {
		return null;
	}
}

export async function keepWindowColour(tray: unknown): Promise<void> {
	if (windowColour(tray)) await atomicWrite(trayFile(), JSON.stringify({ tray }) + "\n");
}

type AWindow = { getFrame(): Rect; isMaximized(): boolean; isMinimized(): boolean; isFullScreen(): boolean };

/** Keeps how a window is left. `changed` is told of every move and size, and writes once they have come to rest. */
export function rememberWindow(window: AWindow, start: LeftWindow, write = (left: LeftWindow) => atomicWrite(leftFile(), JSON.stringify(left) + "\n"), restMs = 400) {
	let last = start;
	let written = JSON.stringify(start);
	let timer: ReturnType<typeof setTimeout> | null = null;
	const now = () => {
		if (timer) clearTimeout(timer);
		timer = null;
		// Out of sight it has a frame of its own, off the screen, and is to come back as it was before.
		if (window.isMinimized() || window.isFullScreen()) return;
		last = window.isMaximized() ? { frame: last.frame, maximized: true } : { frame: window.getFrame(), maximized: false };
		if (JSON.stringify(last) === written) return;
		written = JSON.stringify(last);
		void Promise.resolve(write(last)).catch((err) => console.error(`Where the window stood was not kept: ${err?.message ?? err}`));
	};
	return {
		changed() {
			if (timer) clearTimeout(timer);
			timer = setTimeout(now, restMs);
		},
		stop() {
			if (timer) clearTimeout(timer);
			timer = null;
		},
	};
}
