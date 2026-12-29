// The dialogs and pickers waiting to be shown, first in first out. A second
// request while one is open waits its turn; it never replaces the open one,
// and two overlays can never mount on top of each other simultaneously, so
// every caller's promise resolves cleanly in FIFO order. No DOM: dialogs.tsx
// draws the single overlay at the head.

export type Answer = { button: string; value: string };

export type Request = {
	title: string;
	/** The text the input starts with, for a prompt. */
	value?: string;
	/** A prompt has a text input; a choice has only buttons. */
	input: boolean;
	/** Mask input characters (`type="password"`) for runtime credentials/tokens. */
	secret?: boolean;
	/** Why what is typed cannot be used, or "": it is said in the box, which stays open with the text in it. */
	check?: (value: string) => string | Promise<string>;
	/** The buttons before "Cancel", which every dialog has. */
	buttons: string[];
	/** The button that cannot be undone: never the Enter default. */
	danger?: string;
	/** What each button is, in a line under it. With these the buttons are a list, one under another: for more choices than fit in a row. */
	details?: Record<string, string>;
	resolve: (answer: Answer | null) => void;
};

export type DialogRequest = Request & { kind: "dialog" };

export type QuickPickItemData<T = string> = {
	label: string;
	value: T;
	detail?: string;
	description?: string;
	icon?: string;
	file?: string;
	badge?: { text: string; tone?: string };
	checked?: boolean;
	danger?: boolean;
	divide?: boolean;
	keywords?: string;
	/**
	 * A line that leads further than the list, to a box or a list of its own. It stands under what fits, whatever is typed,
	 * and what is typed goes along: it is told when the line is chosen, "" where that looked for the line itself.
	 */
	further?: true | ((typed: string) => void);
	/** Whether what is typed is meant for this line and not for the others that lead further: then it is the first of them. */
	meant?: (typed: string) => boolean;
};

/** What is typed as a row of its own. With `first` it stands above the others and Enter takes it, and else below them. */
export type QuickPickTyped<T = string> = QuickPickItemData<T> & { first?: boolean };

export type QuickPickQueueOptions<T = string> = {
	title: string;
	placeholder?: string;
	items: QuickPickItemData<T>[];
	empty?: string;
	searchable?: boolean;
	/** What stands in the box when it opens. */
	value?: string;
	/** More that fits what is typed, where `items` is not all there is. */
	find?: (text: string) => Promise<QuickPickItemData<T>[]>;
	/** What is typed as a row of its own, where it may be taken as it is. */
	typed?: (text: string) => QuickPickTyped<T> | null;
	/** What belongs to the list and cannot be chosen, in a quiet line below it. */
	note?: string;
};

export type QuickPickRequest<T = any> = {
	kind: "pick";
	title: string;
	placeholder: string;
	items: QuickPickItemData<T>[];
	empty: string;
	searchable: boolean;
	value?: string;
	find?: (text: string) => Promise<QuickPickItemData<T>[]>;
	typed?: (text: string) => QuickPickTyped<T> | null;
	note?: string;
	resolve: (value: T | null) => void;
};

export type QuickPickManyQueueOptions<T = string> = {
	title: string;
	placeholder?: string;
	items: QuickPickItemData<T>[];
	initialSelected?: T[];
	empty?: string;
	confirmLabel?: string;
};

export type QuickPickManyRequest<T = any> = {
	kind: "pick-many";
	title: string;
	placeholder: string;
	items: QuickPickItemData<T>[];
	initialSelected?: T[];
	empty: string;
	confirmLabel: string;
	resolve: (values: T[] | null) => void;
};

export type FileBrowserPinnedItem = {
	path: string;
	rel: string;
	detail?: string;
};

export type FileBrowserQueueOptions = {
	title?: string;
	root: string;
	initialDir?: string;
	pinned?: FileBrowserPinnedItem[];
	pinnedLabel?: string;
	exclude?: Set<string> | Iterable<string>;
	/** What it looks for when it opens. */
	query?: string;
};

export type FileBrowserRequest = {
	kind: "file";
	title: string;
	root: string;
	initialDir: string;
	pinned: FileBrowserPinnedItem[];
	pinnedLabel: string;
	exclude: Set<string>;
	query?: string;
	resolve: (picked: { path: string; rel: string } | null) => void;
};

/** A path to save to or to open, browsed for on the disk (PathBrowser.tsx, ADR 0092). */
export type PathBrowserOptions = {
	title: string;
	mode: "save" | "folder" | "file";
	/** What its button does with the folder shown: "Open" it, "Use" it, "Add" it. */
	verb?: string;
	/** The folder it opens in. For a save it may not be there yet. */
	dir: string;
	/** The name a save starts with. */
	name?: string;
	/** The endings a saved file may have, the first the one it is given: ".csv". */
	endings?: readonly string[];
	/** What a name typed without any ending gets, where any is allowed. */
	ending?: string;
	/** The endings of the files to open, and what they are called together. */
	types?: readonly string[];
	kindOfFile?: string;
	/** The only folders it may go in; with none given, anywhere. */
	within?: readonly { name: string; path: string }[];
	/** Folders to begin from, before the person's own. */
	places?: readonly { name: string; path: string }[];
	/** What of a file that is there: replaced, once that is said yes to; not taken; or taken as it is, for the caller to open. */
	existing?: "replace" | "refuse" | "take";
	/** Why nothing can be saved there, or nothing. */
	problem?: (path: string) => string;
	/** What replacing this file means, where it is more than its text on the disk. */
	replaceNote?: (path: string) => string;
};

export type PathBrowserRequest = {
	kind: "path";
	title: string;
	mode: "save" | "folder" | "file";
	verb: string;
	dir: string;
	name: string;
	endings: readonly string[];
	ending: string;
	types: readonly string[] | null;
	kindOfFile: string;
	within: readonly { name: string; path: string }[] | null;
	places: { name: string; path: string }[];
	existing: "replace" | "refuse" | "take";
	problem: (path: string) => string;
	replaceNote: (path: string) => string;
	resolve: (picked: { path: string; replacing: boolean } | null) => void;
};

export type DialogOverlay = DialogRequest | QuickPickRequest | QuickPickManyRequest | FileBrowserRequest | PathBrowserRequest;

/** The button Enter presses: the first one, unless it is the dangerous one. Null is Cancel. */
export function defaultButton(request: Pick<Request, "buttons" | "danger">): string | null {
	const first = request.buttons[0];
	return first !== undefined && first !== request.danger ? first : null;
}

export class DialogQueue {
	private waiting: DialogOverlay[] = [];
	private lastShownDialog: Request | null = null;

	/**
	 * `show` is told the dialog request to draw (and null when the head is not a
	 * modal dialog or none is left). Optional `onOverlay` receives every overlay
	 * kind (dialog, QuickPick, multi-select QuickPick, workspace file browser)
	 * from the same single FIFO queue.
	 */
	constructor(
		private show: (request: Request | null) => void,
		private onOverlay?: (overlay: DialogOverlay | null) => void,
	) {}

	/** Creates a queue driven solely by a unified overlay observer (used by `dialogs.tsx`). */
	static unified(onOverlay: (overlay: DialogOverlay | null) => void): DialogQueue {
		return new DialogQueue(() => {}, onOverlay);
	}

	/** The open prompt/choice dialog at the head of the queue, or null if none (or another overlay kind is open). */
	get current(): Request | null {
		const head = this.waiting[0];
		return head?.kind === "dialog" ? head : null;
	}

	/** The single active overlay at the head of the unified FIFO queue, or null when idle. */
	get active(): DialogOverlay | null {
		return this.waiting[0] ?? null;
	}

	get length(): number {
		return this.waiting.length;
	}

	private emitHead() {
		const head = this.waiting[0] ?? null;
		const nextDialog = head?.kind === "dialog" ? head : null;
		if (nextDialog !== this.lastShownDialog) {
			this.lastShownDialog = nextDialog;
			this.show(nextDialog);
		}
		this.onOverlay?.(head);
	}

	private push(overlay: DialogOverlay) {
		this.waiting.push(overlay);
		if (this.waiting.length === 1) this.emitHead();
	}

	/** A prompt: the text entered, or null when cancelled. */
	ask(title: string, value = "", options?: Pick<Request, "secret" | "check">): Promise<string | null> {
		return new Promise((resolve) =>
			this.push({
				kind: "dialog",
				title,
				value,
				input: true,
				secret: options?.secret,
				check: options?.check,
				buttons: ["OK"],
				resolve: (a) => resolve(a && a.button === "OK" ? a.value : null),
			}),
		);
	}

	/** A choice: the button pressed, or null when cancelled. */
	choose(title: string, buttons: string[], options: { danger?: string; details?: Record<string, string> } = {}): Promise<string | null> {
		return new Promise((resolve) =>
			this.push({
				kind: "dialog",
				title,
				buttons,
				input: false,
				danger: options.danger,
				details: options.details,
				resolve: (a) => resolve(a?.button ?? null),
			}),
		);
	}

	/** A single-select QuickPick list: the picked value, or null when cancelled. */
	quickPick<T = string>(options: QuickPickQueueOptions<T>): Promise<T | null> {
		return new Promise((resolve) =>
			this.push({
				kind: "pick",
				title: options.title,
				placeholder: options.placeholder ?? "Type to filter…",
				items: options.items,
				empty: options.empty ?? "No matching items.",
				searchable: options.searchable ?? true,
				...(options.value ? { value: options.value } : {}),
				...(options.find ? { find: options.find } : {}),
				...(options.typed ? { typed: options.typed } : {}),
				...(options.note ? { note: options.note } : {}),
				resolve,
			}),
		);
	}

	/** A multi-select QuickPick list: the confirmed array of values, or null when cancelled. */
	quickPickMany<T = string>(options: QuickPickManyQueueOptions<T>): Promise<T[] | null> {
		return new Promise((resolve) =>
			this.push({
				kind: "pick-many",
				title: options.title,
				placeholder: options.placeholder ?? "Type to filter…",
				items: options.items,
				...(options.initialSelected !== undefined ? { initialSelected: options.initialSelected } : {}),
				empty: options.empty ?? "No matching items.",
				confirmLabel: options.confirmLabel ?? "Confirm",
				resolve,
			}),
		);
	}

	/** A workspace file browser: the picked `{ path, rel }`, or null when cancelled. */
	browseWorkspaceFile(options: FileBrowserQueueOptions): Promise<{ path: string; rel: string } | null> {
		const exclude = options.exclude instanceof Set ? options.exclude : new Set(options.exclude ?? []);
		return new Promise((resolve) =>
			this.push({
				kind: "file",
				title: options.title ?? "Select a file",
				root: options.root,
				initialDir: options.initialDir ?? options.root,
				pinned: options.pinned ?? [],
				pinnedLabel: options.pinnedLabel ?? "Suggested files",
				exclude,
				...(options.query ? { query: options.query } : {}),
				resolve,
			}),
		);
	}

	/** A path browsed for: where it is, and whether a file there is to be replaced. Null when cancelled. */
	browsePath(options: PathBrowserOptions): Promise<{ path: string; replacing: boolean } | null> {
		return new Promise((resolve) =>
			this.push({
				kind: "path",
				title: options.title,
				mode: options.mode,
				verb: options.verb ?? "Open",
				dir: options.dir,
				name: options.name ?? "",
				endings: options.endings ?? [],
				ending: options.ending ?? "",
				types: options.types ?? null,
				kindOfFile: options.kindOfFile ?? "files to open",
				within: options.within ?? null,
				places: [...(options.within ?? options.places ?? [])],
				existing: options.existing ?? "replace",
				problem: options.problem ?? (() => ""),
				replaceNote: options.replaceNote ?? (() => ""),
				resolve,
			}),
		);
	}

	/** Answers the open dialog (null cancels it) and shows the next. A request that is not the open one is ignored. */
	finish(request: Request, answer: Answer | null) {
		if (this.waiting[0] !== request) return;
		this.waiting.shift();
		this.emitHead();
		request.resolve(answer);
	}

	/** Answers any open overlay at the head of the queue and advances to the next. Non-head overlays are ignored. */
	finishOverlay(overlay: DialogRequest, value: Answer | null): void;
	finishOverlay<T>(overlay: QuickPickRequest<T>, value: T | null): void;
	finishOverlay<T>(overlay: QuickPickManyRequest<T>, value: T[] | null): void;
	finishOverlay(overlay: FileBrowserRequest, value: { path: string; rel: string } | null): void;
	finishOverlay(overlay: PathBrowserRequest, value: { path: string; replacing: boolean } | null): void;
	finishOverlay(overlay: DialogOverlay, value: any): void;
	finishOverlay(overlay: DialogOverlay, value: any): void {
		if (this.waiting[0] !== overlay) return;
		this.waiting.shift();
		this.emitHead();
		(overlay.resolve as (v: any) => void)(value);
	}

	/** Cancels every active and queued overlay matching `kind`, resolving each with `value` without disturbing other overlays. */
	cancelOverlaysByKind(kind: DialogOverlay["kind"], value: any = null): number {
		const headBefore = this.waiting[0] ?? null;
		const cancelled: DialogOverlay[] = [];
		const kept: DialogOverlay[] = [];
		for (const overlay of this.waiting) {
			if (overlay.kind === kind) cancelled.push(overlay);
			else kept.push(overlay);
		}
		if (!cancelled.length) return 0;
		this.waiting = kept;
		if ((this.waiting[0] ?? null) !== headBefore) this.emitHead();
		for (const overlay of cancelled) {
			(overlay.resolve as (v: any) => void)(value);
		}
		return cancelled.length;
	}
}
