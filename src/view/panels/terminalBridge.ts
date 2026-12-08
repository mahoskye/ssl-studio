// Lightweight bridge between MenuBar and the Integrated Terminal panel so MenuBar
// never statically imports @xterm/xterm while supporting VS Code-aligned Terminal-aware
// Edit / Selection actions (ADR 0032, I-2 Option A).
export type TerminalMenuBridge = {
	hasActiveTerminal: () => boolean;
	activeTerminalAlive: () => boolean;
	activeTerminalHasSelection: () => boolean;
	copyKeys: () => string;
	pasteKeys: () => string;
	findKeys: () => string;
	copySelection: () => Promise<void>;
	paste: () => Promise<void>;
	openFind: () => void;
	selectAll: () => void;
};

let bridge: TerminalMenuBridge | null = null;
let pendingFind = false;

export function registerTerminalBridge(next: TerminalMenuBridge | null): void {
	bridge = next;
	if (next && pendingFind) {
		pendingFind = false;
		next.openFind();
	}
}

/** Synchronously opens Terminal Find (or queues it until Terminal registers) so showBottom/mount never steals focus (C2-D4). */
export function requestTerminalFind(): void {
	if (bridge) {
		bridge.openFind();
	} else {
		pendingFind = true;
	}
}

export function activeTerminalBridge(): TerminalMenuBridge | null {
	return bridge;
}
