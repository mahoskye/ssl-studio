// In-app prompts, confirmations, VS Code-style QuickPick list selectors
// (single- and multi-select), and a searchable Workspace File Browser
// (ADR 0032). Every overlay serializes through one unified FIFO queue so two
// overlays can never mount on top of each other simultaneously.
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js";
import { createAsyncQuery } from "./asyncQuery";
import {
	initialMultiSelectIndices,
	questionAndRest,
	resolveMultiSelectValues,
	safeQuickPickInitialIndex,
	selectAllVisibleIndices,
	shouldUseQuickPick,
	toggleMultiSelectIndex,
} from "../shared/contextMenu";
import { byName } from "../shared/nameOrder";
import { baseName, dirName, isInside, relativeTo } from "../shared/paths";
import { isPlainListJumpKey } from "../shared/quickPrefix";
import { backend } from "./backend";
import {
	defaultButton,
	DialogQueue,
	type DialogOverlay,
	type FileBrowserPinnedItem,
	type FileBrowserRequest,
	type PathBrowserOptions,
	type QuickPickItemData,
	type QuickPickManyRequest,
	type QuickPickRequest,
	type Request,
} from "./dialogQueue";
import { FileMark } from "./FileMark";
import { Icon, type IconName } from "./Icon";
import { Modal } from "./modal";
import { PathBrowser } from "./PathBrowser";
import { fileTier, matchWords } from "./quickRank";
import { canonical, isInsideWorkspace, isPathReadOnly, onWorkspaceFullReset, relativeInWorkspace, state, workspaceFolders, workspaceKey, workspaceResetEpoch } from "./state";

const [activeOverlay, setActiveOverlay] = createSignal<DialogOverlay | null>(null);
const queue = DialogQueue.unified(setActiveOverlay);
/** Active queued overlay (read-only accessor for live component tests). */
export const currentDialogOverlay = () => activeOverlay();
/** Finishes the active queued overlay (advancing the FIFO queue) for deterministic live component tests. */
export const finishDialogOverlay = (overlay: DialogOverlay, value: any) => queue.finishOverlay(overlay, value);

// --- VS Code-style QuickPick & File Browser overlay API ----------------------

export type QuickPickOption<T = string> = Omit<QuickPickItemData<T>, "icon"> & {
	icon?: IconName;
};

export type QuickPickSingleOptions<T = string> = {
	title: string;
	placeholder?: string;
	items: QuickPickOption<T>[];
	empty?: string;
	searchable?: boolean;
	canPickMany?: false;
	/** What stands in the box when it opens. */
	value?: string;
	/** More that fits what is typed, where `items` is not all there is. */
	find?: (text: string) => Promise<QuickPickOption<T>[]>;
	/** What is typed as a row of its own, where it may be taken as it is: below the others, or above them with `first`. */
	typed?: (text: string) => (QuickPickOption<T> & { first?: boolean }) | null;
	/** What belongs to the list and cannot be chosen, in a quiet line below it. */
	note?: string;
};

export type QuickPickManyOptions<T = string> = {
	title: string;
	placeholder?: string;
	items: QuickPickOption<T>[];
	initialSelected?: T[];
	empty?: string;
	confirmLabel?: string;
};

export type FileBrowserPinned = FileBrowserPinnedItem;

/**
 * VS Code-style top-center searchable QuickPick (ADR 0032). Use for selecting
 * from tickets, files, statuses, templates, headings, registries, or options.
 * Pass `canPickMany: true` (or call `quickPickMany`) for multi-select checkboxes.
 */
export function quickPick<T = string>(options: QuickPickManyOptions<T> & { canPickMany: true }): Promise<T[] | null>;
export function quickPick<T = string>(options: QuickPickSingleOptions<T>): Promise<T | null>;
export function quickPick<T = string>(
	options: (QuickPickManyOptions<T> & { canPickMany: true }) | QuickPickSingleOptions<T>,
): Promise<T | T[] | null> {
	if ("canPickMany" in options && options.canPickMany) {
		return quickPickMany(options);
	}
	return queue.quickPick(options);
}

/**
 * VS Code-style top-center multi-select QuickPick with checkboxes, live search
 * that preserves already-checked items, Select all / Clear controls, and
 * Enter-to-confirm / Escape-to-cancel semantics (ADR 0032).
 */
export function quickPickMany<T = string>(options: QuickPickManyOptions<T>): Promise<T[] | null> {
	return queue.quickPickMany(options);
}

/**
 * VS Code-style Workspace File Browser with folder navigation, breadcrumbs,
 * pinned quick-access files, and instant fuzzy search across the workspace.
 */
export function browseWorkspaceFile(options: {
	title?: string;
	root: string;
	initialDir?: string;
	pinned?: FileBrowserPinned[];
	pinnedLabel?: string;
	exclude?: Iterable<string>;
	/** What it looks for when it opens. */
	query?: string;
}): Promise<{ path: string; rel: string } | null> {
	const exclude = new Set<string>();
	for (const p of options.exclude ?? []) exclude.add(canonical(p));
	return queue.browseWorkspaceFile({
		title: options.title,
		root: options.root,
		initialDir: options.initialDir && isInside(options.root, options.initialDir) ? options.initialDir : options.root,
		pinned: options.pinned,
		pinnedLabel: options.pinnedLabel,
		exclude,
		query: options.query,
	});
}

/**
 * Asks where to save a file, or, where the system's own dialog cannot be had, which file or folder to open: browsed
 * for on the disk, or typed (ADR 0092). Never `ask` for a path.
 */
export function browsePath(options: PathBrowserOptions): Promise<{ path: string; replacing: boolean } | null> {
	return queue.browsePath(options);
}

/** Asks for a line of text. Null when cancelled. `secret` masks runtime credentials; `check` says why a text cannot be used. */
export function ask(title: string, value = "", options?: Parameters<typeof queue.ask>[2]): Promise<string | null> {
	return queue.ask(title, value, options);
}

/**
 * Asks for one of `buttons`; "Cancel" is always offered too and gives null.
 * Compact confirmations (1-3 short buttons) render as centered confirmation
 * dialogs; larger option lists render as a VS Code-style QuickPick (ADR 0032).
 */
export function choose(title: string, buttons: string[], options: { danger?: string; details?: Record<string, string> } = {}): Promise<string | null> {
	return queue.choose(title, buttons, options);
}

function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function QuickPickModal(props: { req: QuickPickRequest }) {
	const req = props.req;
	const listId = createUniqueId();
	const [query, setQuery] = createSignal(req.value ?? "");
	// It opens on what is chosen now, as VS Code's lists do: Enter by mistake changes nothing.
	const [chosen, setChosen] = createSignal<QuickPickItemData<any> | null>(req.items.find((item) => item.checked) ?? null);
	let listEl: HTMLDivElement | undefined;

	// What was found stays, whichever answer comes first: the list shows what of it fits.
	const [found, setFound] = createSignal<QuickPickItemData<any>[]>([]);
	createEffect(
		() => query().trim(),
		(q) => {
			if (!q || !req.find) return;
			void req.find(q).then((more) => setFound((had) => [...had, ...more.filter((item) => !had.some((one) => one.value === item.value))]), () => {});
		},
	);

	const fitting = createMemo(() => {
		const q = query().trim();
		if (!q) return req.items;
		const listed = new Set(req.items.map((item) => item.value));
		const typed = req.typed?.(q);
		const whole = (item: QuickPickItemData<any>) => Number(item.label.toLowerCase() === q.toLowerCase());
		const fits = [...req.items, ...found().filter((item) => !listed.has(item.value))]
			.map((item) => {
				// A line that leads further is looked for by its name alone: what it says beside that is no thing of the list.
				const secondary = item.further ? "" : `${item.detail ?? ""} ${item.description ?? ""} ${item.badge?.text ?? ""} ${item.keywords ?? ""}`;
				return { item, score: matchWords(q, item.label, secondary) };
			})
			.filter((x) => x.score > 0)
			// The one whose name was typed out is meant, and not a longer name that has it in it.
			.sort((a, b) => whole(b.item) - whole(a.item) || b.score - a.score)
			.map((x) => x.item);
		if (!typed || fits.some((item) => item.value === typed.value)) return fits;
		return typed.first ? [typed, ...fits] : [...fits, typed];
	});
	/** What fits, and under it the lines that lead further: they are the way on where nothing does. */
	const filtered = createMemo(() => {
		const q = query().trim();
		const fits = fitting();
		const on = req.items.filter((item) => item.further && !fits.includes(item));
		return on.length ? [...fits, ...on.sort((a, b) => Number(b.meant?.(q) ?? false) - Number(a.meant?.(q) ?? false))] : fits;
	});
	/** Where the lines at the end begin that lead further, the first of which may itself fit what is typed. */
	const leadsOn = createMemo(() => filtered().findLastIndex((item, at, all) => at > 0 && Boolean(item.further) && !all[at - 1]!.further));
	/**
	 * The number of the chosen row: the first until one is chosen with a key or the pointer. That one stays chosen when
	 * more is found and the list is sorted anew, or Enter would take the row that has come to its place.
	 */
	const selected = createMemo(() => {
		const row = chosen();
		if (!row) return 0;
		const at = filtered().indexOf(row);
		return Math.max(0, at >= 0 ? at : filtered().findIndex((item) => item.value === row.value));
	});
	const choose = (idx: number) => setChosen(filtered()[Math.max(0, Math.min(idx, filtered().length - 1))] ?? null);
	createEffect(
		() => [selected(), filtered()] as const,
		([idx]) => {
			listEl?.children[idx]?.scrollIntoView({ block: "nearest" });
		},
	);

	const finish = (value: any | null) => queue.finishOverlay(req, value);
	const move = (by: number) => choose(selected() + by);
	const pick = (item: QuickPickItemData<any> | undefined) => {
		if (!item) return;
		if (typeof item.further === "function") item.further(fitting().includes(item) ? "" : query().trim());
		finish(item.value);
	};

	let pointer = "";
	const pointed = (e: MouseEvent, idx: number) => {
		const at = `${e.clientX},${e.clientY}`;
		if (at === pointer) return;
		pointer = at;
		choose(idx);
	};

	return (
		<Modal class="quickpick quickpick-dialog" top asked label={req.title} onClose={() => finish(null)}>
			<div class="quickpick-head">
				<span class="quickpick-title">{req.title}</span>
				<button type="button" class="quickpick-close" aria-label="Close" title="Close (Escape)" onClick={() => finish(null)}>
					<Icon name="close" />
				</button>
			</div>
			<Show when={req.searchable}>
				<input
					data-autofocus
					role="combobox"
					aria-label={req.title}
					aria-expanded="true"
					aria-controls={listId}
					aria-autocomplete="list"
					aria-activedescendant={filtered().length ? `${listId}-${selected()}` : undefined}
					aria-describedby={req.note ? `${listId}-note` : undefined}
					autocomplete="off"
					spellcheck="false"
					placeholder={req.placeholder}
					value={query()}
					onInput={(e) => (setQuery(e.currentTarget.value), setChosen(null))}
					onKeyDown={(e) => {
						if (e.isComposing || e.keyCode === 229) return;
						if (e.key === "ArrowDown") (e.preventDefault(), move(1));
						else if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
						else if (e.key === "PageDown") (e.preventDefault(), move(8));
						else if (e.key === "PageUp") (e.preventDefault(), move(-8));
						else if (isPlainListJumpKey(e) === "Home" && !query()) (e.preventDefault(), choose(0));
						else if (isPlainListJumpKey(e) === "End" && !query()) (e.preventDefault(), choose(filtered().length - 1));
						else if (e.key === "Enter") (e.preventDefault(), e.stopPropagation(), pick(filtered()[selected()]));
					}}
				/>
			</Show>
			<div
				class="items"
				role="listbox"
				id={listId}
				aria-label={req.title}
				aria-activedescendant={!req.searchable && filtered().length ? `${listId}-${selected()}` : undefined}
				tabindex={req.searchable ? undefined : 0}
				data-autofocus={req.searchable ? undefined : ""}
				ref={listEl}
				onKeyDown={(e) => {
					if (req.searchable || e.isComposing || e.keyCode === 229) return;
					if (e.key === "ArrowDown") (e.preventDefault(), move(1));
					else if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
					else if (e.key === "PageDown") (e.preventDefault(), move(8));
					else if (e.key === "PageUp") (e.preventDefault(), move(-8));
					else if (e.key === "Home") (e.preventDefault(), choose(0));
					else if (e.key === "End") (e.preventDefault(), choose(filtered().length - 1));
					else if (e.key === "Enter" || e.key === " ") (e.preventDefault(), e.stopPropagation(), pick(filtered()[selected()]));
				}}
			>
				<For each={filtered()}>
					{(item, i) => (
						<div
							class={[
								"item",
								{
									selected: i() === selected(),
									"quick-noted": Boolean(item.description),
									"quick-divide": query().trim() ? i() === leadsOn() : Boolean(item.divide),
									"quick-danger": Boolean(item.danger),
								},
							]}
							role="option"
							id={`${listId}-${i()}`}
							aria-selected={i() === selected() ? "true" : "false"}
							onMouseMove={(e) => pointed(e, i())}
							onMouseDown={(e) => e.button === 0 && (e.preventDefault(), pick(item))}
						>
							<Show when={item.checked}>
								<Icon name="check" class="quick-item-icon quick-item-check" />
							</Show>
							<Show when={!item.checked && item.file}>
								{(name) => <FileMark name={name()} />}
							</Show>
							<Show when={!item.checked && !item.file && item.icon}>
								{(icon) => <Icon name={icon() as IconName} class="quick-item-icon" />}
							</Show>
							{/* A status is its own coloured word: not once more in front of it. */}
							<Show when={item.badge?.text !== item.label}>
								<span class="label">{item.label}</span>
							</Show>
							<Show when={item.badge}>
								{(b) => <span class={`doc-status tone-${b().tone ?? "waiting"}`}>{b().text}</span>}
							</Show>
							<Show when={item.detail}>
								<span class="detail">{item.detail}</span>
							</Show>
							<Show when={item.description}>
								<span class="quick-note">{item.description}</span>
							</Show>
						</div>
					)}
				</For>
			</div>
			<Show when={!filtered().length}>
				<div class="quick-status" role="status">
					{req.empty}
				</div>
			</Show>
			<Show when={req.note}>
				<div class="quick-status quick-below" id={`${listId}-note`}>
					{req.note}
				</div>
			</Show>
		</Modal>
	);
}

function QuickPickManyModal(props: { req: QuickPickManyRequest }) {
	const req = props.req;
	const listId = createUniqueId();
	const [query, setQuery] = createSignal("");
	const [focused, setFocused] = createSignal(0);
	const [navigatingList, setNavigatingList] = createSignal(false);
	const [picked, setPicked] = createSignal<Set<number>>(initialMultiSelectIndices(req.items, req.initialSelected));
	let inputEl: HTMLInputElement | undefined;
	let listEl: HTMLDivElement | undefined;

	const indexed = req.items.map((item, index) => ({ item, index }));
	const filtered = createMemo(() => {
		const q = query().trim();
		if (!q) return indexed;
		return indexed
			.map((entry) => {
				const secondary = `${entry.item.detail ?? ""} ${entry.item.description ?? ""} ${entry.item.badge?.text ?? ""} ${entry.item.keywords ?? ""}`;
				return { entry, score: matchWords(q, entry.item.label, secondary) };
			})
			.filter((x) => x.score > 0)
			.sort((a, b) => b.score - a.score)
			.map((x) => x.entry);
	});

	createEffect(
		() => [filtered().length, focused()] as const,
		([len, idx]) => {
			if (idx >= len) setFocused(Math.max(0, len - 1));
		},
	);
	createEffect(
		() => [focused(), filtered()] as const,
		([idx]) => {
			listEl?.children[idx]?.scrollIntoView({ block: "nearest" });
		},
	);

	const finish = (values: any[] | null) => queue.finishOverlay(req, values);
	const confirm = () => finish(resolveMultiSelectValues(req.items, picked()));
	const move = (by: number) => {
		setNavigatingList(true);
		setFocused((i) => Math.max(0, Math.min(i + by, filtered().length - 1)));
	};
	const toggleIndex = (origIndex: number) => setPicked((cur) => toggleMultiSelectIndex(cur, origIndex));
	const toggleFocused = () => {
		const entry = filtered()[focused()];
		if (entry) toggleIndex(entry.index);
	};
	const selectAllVisible = () => {
		setPicked((cur) =>
			selectAllVisibleIndices(
				cur,
				filtered().map((entry) => entry.index),
			),
		);
		inputEl?.focus();
	};
	const clearAll = () => {
		setPicked(new Set<number>());
		inputEl?.focus();
	};
	const allVisiblePicked = createMemo(() => {
		const cur = picked();
		const vis = filtered();
		return vis.length > 0 && vis.every((entry) => cur.has(entry.index));
	});
	const confirmText = () => {
		const base = req.confirmLabel?.trim() || "Confirm";
		return /\(enter\)/i.test(base) ? base : `${base} (Enter)`;
	};

	let pointer = "";
	const pointed = (e: MouseEvent, idx: number) => {
		const at = `${e.clientX},${e.clientY}`;
		if (at === pointer) return;
		pointer = at;
		setFocused(idx);
	};

	const onModalKey = (e: KeyboardEvent) => {
		if (e.isComposing || e.keyCode === 229) return false;
		const target = e.target as HTMLElement | null;
		if (target === inputEl || (target && listEl?.contains(target))) return false;
		if (e.key === "ArrowDown") {
			e.preventDefault();
			move(1);
			inputEl?.focus();
			return true;
		}
		if (e.key === "ArrowUp") {
			e.preventDefault();
			move(-1);
			inputEl?.focus();
			return true;
		}
		if (e.key === "Enter" && !target?.closest("button, a[href], input, textarea, select")) {
			e.preventDefault();
			e.stopPropagation();
			confirm();
			return true;
		}
		return false;
	};

	return (
		<Modal class="quickpick quickpick-dialog quickpick-many" top asked label={req.title} onClose={() => finish(null)} onKey={onModalKey}>
			<div class="quickpick-head">
				<span class="quickpick-title">{req.title}</span>
				<div class="quickpick-many-actions">
					<span class="quickpick-many-count" role="status" aria-live="polite">
						{picked().size} selected
					</span>
					<button
						type="button"
						class="quickpick-many-btn"
						disabled={!filtered().length || allVisiblePicked()}
						onClick={selectAllVisible}
					>
						Select all
					</button>
					<button
						type="button"
						class="quickpick-many-btn"
						disabled={picked().size === 0}
						onClick={clearAll}
					>
						Clear
					</button>
					<button type="button" class="quickpick-many-confirm primary" onClick={confirm}>
						{confirmText()}
					</button>
					<button type="button" class="quickpick-close" aria-label="Close" title="Close (Escape)" onClick={() => finish(null)}>
						<Icon name="close" />
					</button>
				</div>
			</div>
			<input
				ref={inputEl}
				data-autofocus
				class="quickpick-search"
				role="combobox"
				aria-label={req.title}
				aria-expanded="true"
				aria-controls={listId}
				aria-autocomplete="list"
				aria-activedescendant={filtered().length ? `${listId}-${focused()}` : undefined}
				autocomplete="off"
				spellcheck="false"
				placeholder={req.placeholder}
				value={query()}
				onInput={(e) => {
					setQuery(e.currentTarget.value);
					setFocused(0);
					setNavigatingList(false);
				}}
				onKeyDown={(e) => {
					if (e.isComposing || e.keyCode === 229) return;
					if (e.key === "ArrowDown") (e.preventDefault(), move(1));
					else if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
					else if (e.key === "PageDown") (e.preventDefault(), move(8));
					else if (e.key === "PageUp") (e.preventDefault(), move(-8));
					else if (isPlainListJumpKey(e) === "Home" && !query()) (e.preventDefault(), setNavigatingList(true), setFocused(0));
					else if (isPlainListJumpKey(e) === "End" && !query()) (e.preventDefault(), setNavigatingList(true), setFocused(Math.max(0, filtered().length - 1)));
					else if (e.key === " " && (!query() || navigatingList())) {
						e.preventDefault();
						toggleFocused();
					} else if (e.key === "Enter") {
						e.preventDefault();
						e.stopPropagation();
						confirm();
					}
				}}
			/>
			<div
				class="items"
				role="listbox"
				aria-multiselectable="true"
				id={listId}
				aria-label={req.title}
				ref={listEl}
				onKeyDown={(e) => {
					if (e.isComposing || e.keyCode === 229) return;
					if (e.key === "ArrowDown") (e.preventDefault(), move(1));
					else if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
					else if (e.key === " ") (e.preventDefault(), toggleFocused());
					else if (e.key === "Enter") (e.preventDefault(), e.stopPropagation(), confirm());
				}}
			>
				<For each={filtered()}>
					{(entry, i) => {
						const item = entry.item;
						const isChecked = () => picked().has(entry.index);
						return (
							<div
								class={[
									"item",
									"quick-multi-item",
									{
										selected: i() === focused(),
										"quick-multi-checked": isChecked(),
										"quick-noted": Boolean(item.description),
										"quick-divide": Boolean(item.divide && !query().trim()),
										"quick-danger": Boolean(item.danger),
									},
								]}
								role="option"
								id={`${listId}-${i()}`}
								aria-selected={isChecked() ? "true" : "false"}
								onMouseMove={(e) => pointed(e, i())}
								onMouseDown={(e) => e.button === 0 && e.preventDefault()}
								onClick={() => {
									setFocused(i());
									toggleIndex(entry.index);
								}}
							>
								<span class={["quick-checkbox", { checked: isChecked() }]} aria-hidden="true">
									<Show when={isChecked()}>
										<Icon name="check" />
									</Show>
								</span>
								<Show when={item.file}>
									{(name) => <FileMark name={name()} />}
								</Show>
								<Show when={!item.file && item.icon}>
									{(icon) => <Icon name={icon() as IconName} class="quick-item-icon" />}
								</Show>
								<span class="label">{item.label}</span>
								<Show when={item.badge}>
									{(b) => <span class={`doc-status tone-${b().tone ?? "waiting"}`}>{b().text}</span>}
								</Show>
								<Show when={item.detail}>
									<span class="detail">{item.detail}</span>
								</Show>
								<Show when={item.description}>
									<span class="quick-note">{item.description}</span>
								</Show>
							</div>
						);
					}}
				</For>
			</div>
			<Show when={!filtered().length}>
				<div class="quick-status" role="status">
					{req.empty}
				</div>
			</Show>
		</Modal>
	);
}

type BrowserRow =
	| { kind: "up"; label: string; dir: string }
	| { kind: "dir"; label: string; path: string; rel: string; divide?: boolean }
	| { kind: "file"; label: string; path: string; rel: string; detail?: string; badge?: string; divide?: boolean };

/** Reactive state controller for `<FileBrowserModal>` (shared with live Solid 2.0.3 assurance tests). */
export function createFileBrowserState(req: FileBrowserRequest) {
	const listId = createUniqueId();
	const wsFolders = () => workspaceFolders();
	const multiRoot = () => wsFolders().length > 1 && wsFolders().some((f) => canonical(f.path) === canonical(req.root));
	const [activeRoot, setActiveRoot] = createSignal(req.root);
	const [dir, setDir] = createSignal(req.initialDir);
	const [query, setQuery] = createSignal(req.query ?? "");
	const [selected, setSelected] = createSignal(0);
	let inputEl: HTMLInputElement | undefined;
	let listEl: HTMLDivElement | undefined;

	const wsFolderSig = createMemo(() =>
		wsFolders()
			.map((f) => canonical(f.path))
			.sort()
			.join("\0"),
	);
	const [entries] = createAsyncQuery(dir, (folder) =>
		backend.list(folder).catch(() => []),
	);
	const [allFiles] = createAsyncQuery(
		() => (query().trim() ? `${workspaceKey()}\0${state.treeVersion}\0${wsFolderSig()}\0${workspaceResetEpoch()}` : (false as const)),
		() => backend.files().catch(() => [] as string[]),
	);

	const breadcrumbs = createMemo(() => {
		const curRoot = activeRoot();
		const matchedFolder = wsFolders().find((f) => canonical(f.path) === canonical(curRoot));
		const rootName = matchedFolder?.name || baseName(curRoot) || "Workspace";
		const rel = relativeTo(curRoot, dir()).replace(/\\/g, "/");
		if (!rel || rel === ".") return [{ label: rootName, path: curRoot }];
		const parts = rel.split("/").filter(Boolean);
		const out = [{ label: rootName, path: curRoot }];
		let acc = curRoot;
		const sep = curRoot.includes("\\") ? "\\" : "/";
		for (const part of parts) {
			acc = acc.endsWith(sep) ? `${acc}${part}` : `${acc}${sep}${part}`;
			out.push({ label: part, path: acc });
		}
		return out;
	});

	const rows = createMemo<BrowserRow[]>(() => {
		const q = query().trim();
		if (q) {
			const wsFiles = allFiles() ?? [];
			const folders = wsFolders();
			const isReqSubfolder = folders.length > 0 && !folders.some((f) => canonical(f.path) === canonical(req.root));
			const ranked: { row: Extract<BrowserRow, { kind: "file" }>; tier: number }[] = [];
			for (const full of wsFiles) {
				if (req.exclude.has(canonical(full))) continue;
				if (!isInsideWorkspace(full)) continue;
				if ((isReqSubfolder || !multiRoot()) && !isInside(req.root, full)) continue;
				const rel = (multiRoot() ? relativeInWorkspace(full) : relativeTo(req.root, full)).replace(/\\/g, "/");
				const tier = fileTier(q, rel);
				if (tier === null) continue;
				const name = baseName(full);
				const folder = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
				ranked.push({
					tier,
					row: { kind: "file", label: name, path: full, rel, detail: folder },
				});
			}
			ranked.sort((a, b) => a.tier - b.tier || a.row.rel.length - b.row.rel.length || byName(a.row.label, b.row.label));
			return ranked.slice(0, 80).map((r) => r.row);
		}

		const out: BrowserRow[] = [];
		const curRoot = activeRoot();
		const atRoot = canonical(dir()) === canonical(curRoot);
		if (atRoot && canonical(curRoot) === canonical(req.root) && req.pinned.length) {
			const availPinned = req.pinned.filter((p) => !req.exclude.has(canonical(p.path)));
			for (const p of availPinned) {
				out.push({
					kind: "file",
					label: baseName(p.path),
					path: p.path,
					rel: p.rel,
					detail: p.detail ?? p.rel,
					badge: req.pinnedLabel,
				});
			}
		}
		if (!atRoot) {
			const parent = dirName(dir());
			if (isInside(curRoot, parent)) {
				out.push({ kind: "up", label: "..", dir: parent });
			}
		}
		const list = (entries() ?? []).slice().sort((a, b) => {
			if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
			return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
		});
		let firstAfterPinned = out.length > 0 && atRoot;
		for (const e of list) {
			if (e.kind === "file" && req.exclude.has(canonical(e.path))) continue;
			const rel = (multiRoot() ? relativeInWorkspace(e.path) : relativeTo(curRoot, e.path)).replace(/\\/g, "/");
			if (e.kind === "dir") {
				out.push({ kind: "dir", label: e.name, path: e.path, rel, divide: firstAfterPinned });
			} else {
				out.push({ kind: "file", label: e.name, path: e.path, rel, detail: formatBytes(e.size), divide: firstAfterPinned });
			}
			firstAfterPinned = false;
		}
		return out;
	});

	createEffect(
		() => [rows().length, selected()] as const,
		([len, idx]) => {
			if (idx >= len) setSelected(Math.max(0, len - 1));
		},
	);
	createEffect(
		() => [selected(), rows()] as const,
		([idx]) => {
			listEl?.children[idx]?.scrollIntoView({ block: "nearest" });
		},
	);

	const finish = (picked: { path: string; rel: string } | null) => queue.finishOverlay(req, picked);
	// Cancel a stale FileBrowserModal immediately if the workspace closes, switches (including same-Primary multi-root),
	// or removes either the original target folder (incl. subfolder roots) or the currently active root pill (D-02, C3-4).
	onCleanup(onWorkspaceFullReset(() => finish(null)));
	const folderValidSig = createMemo(() => {
		const ws = state.workspace;
		if (!ws) return "\x000\x000";
		const folders = workspaceFolders(ws);
		const key = workspaceKey(ws) || ws.root;
		const curActiveRoot = activeRoot();
		const targetValid = folders.some((f) => isInside(f.path, req.root)) ? "1" : "0";
		const activeValid = folders.some((f) => isInside(f.path, curActiveRoot)) ? "1" : "0";
		return `${key}\0${targetValid}\0${activeValid}`;
	});
	createEffect(
		() => folderValidSig(),
		(sig, prev) => {
			if (prev !== undefined && sig !== prev) finish(null);
		},
	);
	const move = (by: number) => setSelected((i) => Math.max(0, Math.min(i + by, rows().length - 1)));
	const activate = (row: BrowserRow | undefined) => {
		if (!row) return;
		if (row.kind === "up") {
			setDir(row.dir);
			setSelected(0);
		} else if (row.kind === "dir") {
			setDir(row.path);
			setSelected(0);
		} else {
			finish({ path: row.path, rel: row.rel });
		}
	};

	let pointer = "";
	const pointed = (e: MouseEvent, idx: number) => {
		const at = `${e.clientX},${e.clientY}`;
		if (at === pointer) return;
		pointer = at;
		setSelected(idx);
	};

	return {
		listId,
		wsFolders,
		multiRoot,
		activeRoot,
		setActiveRoot,
		dir,
		setDir,
		query,
		setQuery,
		selected,
		setSelected,
		entries,
		allFiles,
		breadcrumbs,
		rows,
		finish,
		move,
		activate,
		pointed,
		getInputEl: () => inputEl,
		setInputEl: (el: HTMLInputElement) => {
			inputEl = el;
		},
		setListEl: (el: HTMLDivElement) => {
			listEl = el;
		},
	};
}

export function FileBrowserModal(props: { req: FileBrowserRequest }) {
	const req = props.req;
	const fb = createFileBrowserState(req);
	const { listId, wsFolders, multiRoot, activeRoot, setActiveRoot, dir, setDir, query, setQuery, selected, setSelected, entries, allFiles, breadcrumbs, rows, finish, move, activate, pointed } = fb;
	let inputEl: HTMLInputElement | undefined;

	return (
		<Modal class="quickpick quickpick-dialog file-browser-pick" top asked label={req.title} onClose={() => finish(null)}>
			<div class="quickpick-head">
				<span class="quickpick-title">{req.title}</span>
				<button type="button" class="quickpick-close" aria-label="Close" title="Close (Escape)" onClick={() => finish(null)}>
					<Icon name="close" />
				</button>
			</div>
			<Show when={!query().trim() && multiRoot()}>
				<div class="file-browser-roots" role="tablist" aria-label="Workspace folders">
					<For each={wsFolders()}>
						{(folder) => {
							const on = () => canonical(activeRoot()) === canonical(folder.path);
							return (
								<button
									type="button"
									role="tab"
									aria-selected={on() ? "true" : "false"}
									class={["file-browser-root-pill", { active: on() }]}
									onClick={() => {
										setActiveRoot(folder.path);
										setDir(folder.path);
										setSelected(0);
										inputEl?.focus();
									}}
								>
									<span>{folder.name}</span>
									<Show when={isPathReadOnly(folder.path)}>
										<Icon name="lock" />
									</Show>
								</button>
							);
						}}
					</For>
				</div>
			</Show>
			<Show when={!query().trim()}>
				<nav class="file-browser-crumbs" aria-label="Current folder">
					<For each={breadcrumbs()}>
						{(crumb, i) => (
							<>
								<Show when={i() > 0}>
									<Icon name="chevron-right" class="file-browser-crumb-sep" />
								</Show>
								<button
									type="button"
									class={["file-browser-crumb", { current: i() === breadcrumbs().length - 1 }]}
									onClick={() => (setDir(crumb.path), setSelected(0), inputEl?.focus())}
								>
									{crumb.label}
								</button>
							</>
						)}
					</For>
				</nav>
			</Show>
			<input
				ref={(el) => {
					inputEl = el;
					fb.setInputEl(el);
				}}
				data-autofocus
				role="combobox"
				aria-label={req.title}
				aria-expanded="true"
				aria-controls={listId}
				aria-autocomplete="list"
				aria-activedescendant={rows().length ? `${listId}-${selected()}` : undefined}
				autocomplete="off"
				spellcheck="false"
				placeholder="Type to search any workspace file, or browse folders below…"
				value={query()}
				onInput={(e) => (setQuery(e.currentTarget.value), setSelected(0))}
				onKeyDown={(e) => {
					if (e.isComposing || e.keyCode === 229) return;
					if (e.key === "ArrowDown") (e.preventDefault(), move(1));
					else if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
					else if (e.key === "PageDown") (e.preventDefault(), move(8));
					else if (e.key === "PageUp") (e.preventDefault(), move(-8));
					else if (isPlainListJumpKey(e) === "Home" && !query()) (e.preventDefault(), setSelected(0));
					else if (isPlainListJumpKey(e) === "End" && !query()) (e.preventDefault(), setSelected(Math.max(0, rows().length - 1)));
					else if (e.key === "Backspace" && !query() && canonical(dir()) !== canonical(activeRoot())) {
						e.preventDefault();
						const parent = dirName(dir());
						if (isInside(activeRoot(), parent)) (setDir(parent), setSelected(0));
					} else if (e.key === "Enter") {
						e.preventDefault();
						e.stopPropagation();
						activate(rows()[selected()]);
					}
				}}
			/>
			<div class="items" role="listbox" id={listId} aria-label={req.title} ref={fb.setListEl}>
				<For each={rows()}>
					{(row, i) => (
						<div
							class={[
								"item",
								{
									selected: i() === selected(),
									"quick-divide": row.kind !== "up" && Boolean(row.divide),
								},
							]}
							role="option"
							id={`${listId}-${i()}`}
							aria-selected={i() === selected() ? "true" : "false"}
							onMouseMove={(e) => pointed(e, i())}
							onMouseDown={(e) => e.button === 0 && (e.preventDefault(), activate(row))}
						>
							<Show when={row.kind === "up"}>
								<Icon name="arrow-up" class="quick-item-icon" />
								<span class="label">..</span>
								<span class="detail">Up one folder</span>
							</Show>
							<Show when={row.kind === "dir"}>
								<Icon name="folder" class="quick-item-icon" />
								<span class="label">{row.label}/</span>
								<Icon name="chevron-right" class="file-browser-dir-arrow" />
							</Show>
							<Show when={row.kind === "file"}>
								<FileMark name={row.label} />
								<span class="label">{row.label}</span>
								<Show when={row.kind === "file" && row.badge}>
									<span class="doc-status tone-active">{(row as Extract<BrowserRow, { kind: "file" }>).badge}</span>
								</Show>
								<Show when={row.kind === "file" && row.detail}>
									<span class="detail">{(row as Extract<BrowserRow, { kind: "file" }>).detail}</span>
								</Show>
							</Show>
						</div>
					)}
				</For>
			</div>
			<Show when={entries.loading || (query().trim() && allFiles.loading)}>
				<div class="quick-status" role="status">
					Loading files…
				</div>
			</Show>
			<Show when={!entries.loading && !(query().trim() && allFiles.loading) && !rows().length}>
				<div class="quick-status" role="status">
					{query().trim() ? `No workspace files match “${query().trim()}”.` : "This folder has no attachable files."}
				</div>
			</Show>
		</Modal>
	);
}

function ChooseQuickPick(props: { request: Request }) {
	const request = props.request;
	const listId = createUniqueId();
	const searchable = true;
	const [query, setQuery] = createSignal("");
	const [selected, setSelected] = createSignal(safeQuickPickInitialIndex(request.buttons, request.danger));
	const [explicitPick, setExplicitPick] = createSignal(false);
	let listEl: HTMLDivElement | undefined;
	const longPrompt = request.title.length > 64 || request.title.includes("\n");
	const [asked, more] = questionAndRest(request.title);

	const filterButtons = (raw: string) => {
		const q = raw.trim();
		if (!q) return request.buttons;
		return request.buttons
			.map((b) => ({ button: b, score: matchWords(q, b, request.details?.[b] ?? "") }))
			.filter((x) => x.score > 0)
			.sort((a, b) => b.score - a.score)
			.map((x) => x.button);
	};
	const filtered = createMemo(() => filterButtons(query()));

	createEffect(
		() => [filtered(), selected(), explicitPick()] as const,
		([list, idx, explicit]) => {
			if (idx >= list.length || (idx >= 0 && list[idx] === request.danger && !explicit)) {
				setSelected(safeQuickPickInitialIndex(list, request.danger));
			}
		},
	);
	createEffect(
		() => [selected(), filtered()] as const,
		([idx]) => {
			if (idx >= 0) listEl?.children[idx]?.scrollIntoView({ block: "nearest" });
		},
	);

	const finish = (button: string | null) => queue.finish(request, button ? { button, value: "" } : null);
	const pick = (button: string | undefined) => {
		if (!button) return;
		finish(button);
	};
	const move = (by: number) => {
		const len = filtered().length;
		if (!len) return;
		setExplicitPick(true);
		setSelected((i) => {
			if (i < 0) return by > 0 ? 0 : len - 1;
			return Math.max(0, Math.min(i + by, len - 1));
		});
	};

	let pointer = "";
	const pointed = (e: MouseEvent, idx: number) => {
		const at = `${e.clientX},${e.clientY}`;
		if (at === pointer) return;
		pointer = at;
		setExplicitPick(true);
		setSelected(idx);
	};

	return (
		<Modal class="quickpick quickpick-dialog" top asked label={request.title} onClose={() => finish(null)}>
			<div class="quickpick-head">
				<span class="quickpick-title">{longPrompt ? asked || "Choose an option" : request.title}</span>
				<button type="button" class="quickpick-close" aria-label="Cancel" title="Cancel (Escape)" onClick={() => finish(null)}>
					<Icon name="close" />
				</button>
			</div>
			<Show when={longPrompt}>
				<p
					class="dialog-message quickpick-prompt"
					style={{
						padding: "var(--space-3) var(--space-5)",
						"border-bottom": "1px solid var(--border)",
						"font-size": "var(--text-sm)",
						color: "var(--fg)",
					}}
				>
					{asked ? more : request.title}
				</p>
			</Show>
			<Show when={searchable}>
				<input
					data-autofocus
					role="combobox"
					aria-label={request.title}
					aria-expanded="true"
					aria-controls={listId}
					aria-autocomplete="list"
					aria-activedescendant={filtered().length && selected() >= 0 ? `${listId}-${selected()}` : undefined}
					autocomplete="off"
					spellcheck="false"
					placeholder="Type to filter options…"
					value={query()}
					onInput={(e) => {
						const val = e.currentTarget.value;
						setQuery(val);
						setExplicitPick(false);
						setSelected(safeQuickPickInitialIndex(filterButtons(val), request.danger));
					}}
					onKeyDown={(e) => {
						if (e.isComposing || e.keyCode === 229) return;
						if (e.key === "ArrowDown") (e.preventDefault(), move(1));
						else if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
						else if (e.key === "PageDown") (e.preventDefault(), move(8));
						else if (e.key === "PageUp") (e.preventDefault(), move(-8));
						else if (isPlainListJumpKey(e) === "Home" && !query() && filtered().length) (e.preventDefault(), setExplicitPick(true), setSelected(0));
						else if (isPlainListJumpKey(e) === "End" && !query() && filtered().length) (e.preventDefault(), setExplicitPick(true), setSelected(filtered().length - 1));
						else if (e.key === "Enter") {
							e.preventDefault();
							e.stopPropagation();
							const idx = selected();
							const cur = idx >= 0 ? filtered()[idx] : undefined;
							if (cur && (cur !== request.danger || explicitPick())) pick(cur);
						}
					}}
				/>
			</Show>
			<div class="items" role="listbox" id={listId} aria-label={request.title} ref={listEl}>
				<For each={filtered()}>
					{(button, i) => (
						<div
							class={[
								"item",
								{
									selected: i() === selected(),
									"quick-noted": Boolean(request.details?.[button]),
									"quick-danger": button === request.danger,
								},
							]}
							role="option"
							id={`${listId}-${i()}`}
							aria-selected={i() === selected() ? "true" : "false"}
							onMouseMove={(e) => pointed(e, i())}
							onMouseDown={(e) => e.button === 0 && (e.preventDefault(), finish(button))}
						>
							<span class="label">{button}</span>
							<Show when={request.details?.[button]}>
								<span class="quick-note">{request.details![button]}</span>
							</Show>
						</div>
					)}
				</For>
			</div>
			<Show when={!filtered().length}>
				<div class="quick-status" role="status">
					No options match “{query().trim()}”.
				</div>
			</Show>
		</Modal>
	);
}

function Dialog(props: { request: Request }) {
	const request = props.request;
	if (!request.input && shouldUseQuickPick(request.buttons, request.details, request.danger)) {
		return <ChooseQuickPick request={request} />;
	}
	const titleId = createUniqueId();
	const inputId = createUniqueId();
	let input: HTMLInputElement | undefined;
	const enter = defaultButton(request);
	// Read once: Solid writes an input's value anew with each other attribute of it that changes, and the box had the old
	// name again in the moment in which it said what was wrong with the new one.
	const first = request.value ?? "";
	const [problem, setProblem] = createSignal("");
	const problemId = createUniqueId();
	/** A name that will not do keeps the box open: closed with a notice, what was typed was gone. */
	const submit = async () => {
		const value = input?.value ?? "";
		const why = (await request.check?.(value)) ?? "";
		if ((input?.value ?? "") !== value) return;
		if (!why) return finish(enter);
		setProblem(why);
		input?.focus();
	};
	const finish = (button: string | null) => {
		const value = input?.value ?? "";
		if (request.secret && input) input.value = "";
		queue.finish(request, button ? { button, value } : null);
	};
	return (
		<Modal
			class="dialog"
			asked
			labelledBy={titleId}
			onClose={() => finish(null)}
			onSubmit={(e) => {
				e.preventDefault();
				void submit();
			}}
		>
			<Show
				when={request.input}
				fallback={
					<p class="dialog-message" id={titleId}>
						{request.title}
					</p>
				}
			>
				<label for={inputId}>
					<span id={titleId}>{request.title}</span>
					<input
						id={inputId}
						type={request.secret ? "password" : "text"}
						ref={input}
						value={first}
						data-autofocus="select"
						autocomplete={request.secret ? "new-password" : "off"}
						spellcheck="false"
						aria-invalid={problem() ? "true" : undefined}
						aria-describedby={problem() ? problemId : undefined}
						onInput={() => problem() && setProblem("")}
					/>
				</label>
				<Show when={problem()}>
					<p id={problemId} class="dialog-problem" role="alert">
						{problem()}
					</p>
				</Show>
			</Show>
			<div class={["buttons", { list: Boolean(request.details) }]}>
				<For each={request.buttons}>
					{(button) => (
						<button
							type={button === enter ? "submit" : "button"}
							class={{ primary: button === enter, danger: button === request.danger }}
							data-autofocus={!request.input && button === enter ? "" : undefined}
							onClick={() => button !== enter && finish(button)}
						>
							{button}
							<Show when={request.details?.[button]}>
								<span class="detail">{request.details?.[button]}</span>
							</Show>
						</button>
					)}
				</For>
				<button type="button" class={{ primary: enter === null }} data-autofocus={!request.input && enter === null ? "" : undefined} onClick={() => finish(null)}>
					Cancel
				</button>
			</div>
		</Modal>
	);
}

export function Dialogs() {
	onCleanup(
		onWorkspaceFullReset(() => {
			queue.cancelOverlaysByKind("file", null);
			queue.cancelOverlaysByKind("path", null);
		}),
	);
	return (
		<Show when={activeOverlay()} keyed>
			{(active) =>
				active.kind === "dialog" ? (
					<Dialog request={active} />
				) : active.kind === "pick" ? (
					<QuickPickModal req={active} />
				) : active.kind === "pick-many" ? (
					<QuickPickManyModal req={active} />
				) : active.kind === "path" ? (
					<PathBrowser req={active} finish={(picked) => queue.finishOverlay(active, picked)} />
				) : (
					<FileBrowserModal req={active} />
				)
			}
		</Show>
	);
}
