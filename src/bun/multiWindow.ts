// Pure multi-window quit coordinator for Electrobun desktop builds (ADR 0042 & ADR 0056).
// Kept free of Electrobun imports so multi-window before-quit / close flows can be tested deterministically.

export type ManagedWindowHandle = {
	mayClose: () => boolean;
	closeWindow: () => void;
	disposeOnce: () => void;
};

export class MultiWindowCoordinator<T extends ManagedWindowHandle = ManagedWindowHandle> {
	private readonly windows = new Set<T>();
	private quittingAll = false;
	private pendingQuit = new Set<T>();

	constructor(private readonly quitApp: () => void) {}

	get size(): number {
		return this.windows.size;
	}

	get isQuittingAll(): boolean {
		return this.quittingAll;
	}

	all(): T[] {
		return [...this.windows];
	}

	register(win: T): void {
		this.windows.add(win);
	}

	/** Removes a window on close/dispose and finishes a coordinated app quit once the last blocking window closes. */
	unregister(win: T): void {
		this.windows.delete(win);
		this.pendingQuit.delete(win);
		if (!this.quittingAll) return;
		if (this.windows.size === 0) {
			this.quittingAll = false;
		} else if (this.pendingQuit.size === 0) {
			this.quitApp();
		}
	}

	/** Invoked by a window's `host.quit()` (e.g. after keeping unsaved edits on close). */
	requestWindowQuit(win: T): void {
		this.pendingQuit.delete(win);
		if (this.quittingAll) {
			if (this.pendingQuit.size === 0) {
				this.quitApp();
				return;
			}
			win.closeWindow();
			return;
		}
		if (this.windows.size <= 1) {
			this.quitApp();
		} else {
			win.closeWindow();
		}
	}

	/**
	 * Invoked on Electrobun `before-quit` (Cmd+Q / Dock Quit / Utils.quit()).
	 * Returns `true` when every window may close immediately (and disposes all windows),
	 * or `false` while waiting for dirty windows to keep unsaved edits.
	 */
	beforeQuit(): boolean {
		const blocking: T[] = [];
		for (const win of [...this.windows]) {
			if (!win.mayClose()) blocking.push(win);
		}
		if (blocking.length > 0) {
			this.quittingAll = true;
			this.pendingQuit = new Set(blocking);
			return false;
		}
		this.quittingAll = false;
		this.pendingQuit.clear();
		this.disposeAll();
		return true;
	}

	cancelQuit(): void {
		this.quittingAll = false;
		this.pendingQuit.clear();
	}

	disposeAll(): void {
		for (const win of [...this.windows]) win.disposeOnce();
		this.windows.clear();
		this.pendingQuit.clear();
		this.quittingAll = false;
	}
}
