// The browse dialog (ADR 0092): where a file is saved, and, in a browser tab, which file or folder is opened. In the
// app opening is the system's own dialog; there is none to save with.
//
// The name box has the keyboard throughout: a name, or a path from the folder shown or from anywhere, may be typed
// in it, so nobody who knows the way has to click it. The arrow keys go to the folders under it.
import { createEffect, createMemo, createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import { isHiddenPathName, nameTrouble, splitTyped, wayFrom, withAnyEnding, withEnding } from "../shared/browsePath";
import { baseName, dirName, isInside, joinPath, relativeTo } from "../shared/paths";
import type { Browsed, BrowseEntry, BrowsePlace } from "../shared/protocol";
import { backend } from "./backend";
import type { PathBrowserRequest } from "./dialogQueue";
import { FileMark } from "./FileMark";
import { Icon } from "./Icon";
import { isMacPlatform } from "./keys";
import { Modal } from "./modal";

export type PickedPath = { path: string; replacing: boolean };

/** Whether a name there is found whatever its capitals: on Windows' own disks, and as macOS comes. */
const sameWhateverTheCase = (path: string) => /^([a-z]:|\\\\)/i.test(path) || isMacPlatform();

type Row = { kind: "up" | "dir" | "file"; name: string; path: string };

export function createPathBrowserState(req: PathBrowserRequest, finish: (picked: PickedPath | null) => void) {
	const [listing, setListing] = createSignal<Browsed | null>(null);
	const [places, setPlaces] = createSignal<BrowsePlace[]>(req.places);
	const [typed, setTyped] = createSignal(req.name);
	const [selected, setSelected] = createSignal(-1);
	const [problem, setProblem] = createSignal("");
	const [busy, setBusy] = createSignal(false);
	/** A folder that has not answered for a while: a drive of the network, or one that is asleep. */
	const [waiting, setWaiting] = createSignal(false);
	/** The file that is there already, once the person has asked to save over it: it is asked here, so a "no" loses nothing. */
	const [taken, setTaken] = createSignal<string | null>(null);
	/** The name of the folder being made, while it is typed. */
	const [making, setMaking] = createSignal<string | null>(null);

	const saving = req.mode === "save";
	let seq = 0;
	let done = false;
	const finishOnce = (picked: PickedPath | null) => {
		if (done) return;
		done = true;
		finish(picked);
	};

	/** The outermost folder the dialog may show from here; null where there is no limit. */
	const rootOf = (path: string) => req.within?.find((folder) => isInside(folder.path, path)) ?? null;
	const outOfReach = (path: string) => (req.within && !rootOf(path) ? `${path} is outside ${req.within.length === 1 ? req.within[0]!.name : "the open folders"}, and this can only be ${saving ? "saved in" : "chosen from"} there.` : "");
	const dir = () => listing()?.path ?? req.dir;
	const said = (e: any) => String(e?.message ?? e);

	/** What the dialog says of a folder or a file, unless something else was asked meanwhile. */
	const look = async (path: string): Promise<Browsed | null> => {
		const mine = ++seq;
		setBusy(true);
		const slow = setTimeout(() => mine === seq && !done && setWaiting(true), 600);
		try {
			const found = await backend.browse(path);
			return mine === seq && !done ? found : null;
		} catch (e) {
			if (mine === seq && !done) setProblem(said(e));
			return null;
		} finally {
			clearTimeout(slow);
			if (mine === seq) still();
		}
	};
	/** Nothing is waited for any more, whatever the disk still answers. */
	const still = () => {
		seq++;
		setBusy(false);
		setWaiting(false);
	};
	const show = (found: Browsed) => {
		setListing(found);
		setSelected(-1);
		setProblem("");
		setTaken(null);
		setMaking(null);
	};
	const go = async (path: string): Promise<boolean> => {
		const far = outOfReach(path);
		if (far) return setProblem(far), false;
		const found = await look(path);
		if (!found) return false;
		// A folder that has gone since it was listed; the one the dialog opens in may not be there yet, and is made by the save.
		if (!found.there && !(saving && listing() === null)) return setProblem(`${found.path} is not there.`), false;
		if (!saving) setTyped("");
		show(found);
		return true;
	};
	const start = async () => {
		if (!req.within) void backend.browsePlaces().then((more) => !done && setPlaces([...req.places, ...more.filter((place) => !req.places.some((mine) => mine.path === place.path))])).catch(() => {});
		if (await go(req.dir)) return;
		// Where it was to open cannot be read: the nearest folder above that can.
		for (let path = req.dir; !done && !listing(); ) {
			const up = dirName(path);
			if (!up || up === path || outOfReach(up)) break;
			if (await go((path = up))) break;
		}
	};

	/** With letters typed to open something, the names that hold them; to save, everything: the letters are a new name. */
	const filter = createMemo(() => {
		const text = typed().trim();
		return saving || /[\\/~]/.test(text) ? "" : text.toLowerCase();
	});
	const listed = (entry: BrowseEntry) => {
		if (entry.kind === "file" && (req.mode === "folder" || (req.types && !req.types.some((type) => entry.name.toLowerCase().endsWith(type))))) return false;
		if (filter()) return entry.name.toLowerCase().includes(filter());
		return !entry.hidden && !isHiddenPathName(entry.name);
	};
	const rows = createMemo<Row[]>(() => {
		const now = listing();
		if (!now) return [];
		const up = dirName(now.path);
		const out: Row[] = up && up !== now.path && !filter() && !(req.within && !rootOf(up)) ? [{ kind: "up", name: "..", path: up }] : [];
		return out.concat(now.entries.filter(listed));
	});
	/** Why a folder looks empty that is not. */
	const quiet = createMemo(() => {
		const now = listing();
		if (!now) return busy() ? "Reading the folder…" : "";
		if (!now.there) return "This folder is not there yet. It is made when you save.";
		if (now.more) return `${now.more.toLocaleString("en")} more are not listed. Type a whole name to go to one.`;
		if (rows().some((row) => row.kind !== "up")) return "";
		if (filter()) return `Nothing here has “${typed().trim()}” in its name.`;
		const files = now.entries.filter((entry) => entry.kind === "file" && !entry.hidden).length;
		if (!files) return "This folder is empty.";
		return req.mode === "folder" ? `No folders in here, and ${files} ${files === 1 ? "file" : "files"}.` : `No ${req.kindOfFile} in here, and ${files} other ${files === 1 ? "file" : "files"}.`;
	});

	const crumbs = createMemo(() => {
		const at = dir();
		const root = rootOf(at);
		if (root) {
			const out = [{ label: root.name, path: root.path }];
			for (const part of relativeTo(root.path, at).split("/").filter(Boolean)) out.push({ label: part, path: joinPath(out.at(-1)!.path, part) });
			return out;
		}
		const out: { label: string; path: string }[] = [];
		for (let path = at; path; ) {
			const up = dirName(path);
			const top = !up || up === path;
			out.unshift({ label: top ? path.replace(/(.)[\\/]+$/, "$1") : baseName(path), path });
			if (top) break;
			path = up;
		}
		return out;
	});

	const type = (text: string) => {
		// What was asked of the disk was for the name before this one.
		if (busy() && listing()) still();
		setTyped(text);
		setProblem("");
		setTaken(null);
		// What is typed to open something is looked for here, and the first that has it is the one Enter takes.
		setSelected(!saving && text.trim() && !/[\\/~]/.test(text) ? 0 : -1);
	};

	/** Takes `name` in `folder`, once nothing speaks against it: the disk is asked, since a listing may be cut short or old. */
	const save = async (folder: Browsed, name: string, replace: boolean) => {
		const file = req.ending ? withAnyEnding(name, req.ending) : withEnding(name, req.endings);
		const wrong = nameTrouble(file);
		if (wrong) return setProblem(wrong);
		// Through a link out of the project nothing is written, but where it leads something may be.
		const at = folder.leads ?? folder.path;
		const trouble = outOfReach(joinPath(at, file)) || req.problem(joinPath(at, file));
		if (trouble) return setProblem(trouble);
		const found = folder.there ? await look(joinPath(at, file)) : null;
		if (folder.there && !found) return;
		if (found?.there && !found.file) return setProblem(`${file} is the name of a folder here.`);
		// Under the name it has: Windows and macOS find a file whatever the capitals.
		const path = joinPath(at, found?.file ?? file);
		if (!found?.file) return finishOnce({ path, replacing: false });
		if (req.existing === "refuse") return setProblem(`${found.file} is here already. Give it another name.`);
		if (req.existing === "replace" && !replace) {
			setProblem("");
			setTaken(path);
			return;
		}
		finishOnce({ path, replacing: true });
	};

	/** What Enter in the box and the button do: save under the name, or open the folder shown or the one typed. */
	const accept = async (replace = false) => {
		const now = listing();
		if (!now || busy()) return;
		const text = typed().trim();
		if (!text) return req.mode === "folder" ? finishOnce({ path: now.path, replacing: false }) : setProblem(saving ? "Give the file a name." : "Choose a file.");
		const way = splitTyped(text);
		if (!way.path) {
			// A plain name: the folder of that name is gone into, whatever the case.
			const folders = now.entries.filter((entry) => entry.kind === "dir");
			const folder = saving ? (folders.find((entry) => entry.name === text) ?? folders.find((entry) => sameWhateverTheCase(now.path) && entry.name.toLowerCase() === text.toLowerCase())) : undefined;
			if (folder) return void ((await go(folder.path)) && setTyped(req.name));
			if (saving) return save(now, text, replace);
			// One that is not among those listed is gone to by its whole name.
			if (rows().length || !now.more) return activate(rows()[Math.max(0, selected())]);
		}
		const whole = wayFrom(now.path, text);
		const far = way.home ? "" : outOfReach(whole);
		if (far) return setProblem(far);
		const found = await look(whole);
		if (!found) return;
		const beyond = outOfReach(found.path);
		if (beyond) return setProblem(beyond);
		if (found.there && !found.file) {
			if (req.mode === "folder") return finishOnce({ path: found.path, replacing: false });
			setTyped(saving ? req.name : "");
			return show(found);
		}
		if (!saving) {
			if (!found.file) return setProblem(`${found.path} is not there.`);
			if (req.mode === "folder") return setProblem(`${found.file} is a file.`);
			return finishOnce({ path: joinPath(found.path, found.file), replacing: false });
		}
		if (/[\\/]$/.test(text)) return setProblem(`${found.path} is not there. “New folder” makes one.`);
		// A file in another folder: shown there, so that what is asked next is asked of what is on the screen.
		const folder = found.file ? found : await look(dirName(found.path));
		if (!folder) return;
		const name = found.file ?? baseName(found.path);
		show(folder);
		setTyped(name);
		// A folder that is not there is shown as that before anything is made of it: it may be a slip of the keys.
		if (folder.there) await save(folder, name, replace);
	};

	const activate = (row: Row | undefined) => {
		if (!row) return;
		if (row.kind !== "file") return void go(row.path);
		if (!saving) return finishOnce({ path: row.path, replacing: false });
		// To save over a file, or beside it under a name like it: its name goes in the box, and the button does the rest.
		type(row.name);
	};
	const move = (by: number) => setSelected((i) => Math.max(rows().length ? 0 : -1, Math.min(i + by, rows().length - 1)));

	const makeFolder = async () => {
		const name = (making() ?? "").trim();
		if (!name) return setMaking(null);
		const wrong = /[\\/]/.test(name) ? "One folder at a time: a name, without a slash." : nameTrouble(name);
		if (wrong) return setProblem(wrong);
		const path = joinPath(dir(), name);
		const trouble = req.problem(joinPath(path, "file"));
		if (trouble) return setProblem(trouble);
		try {
			await backend.browseNewFolder(path);
		} catch (e) {
			if (!done) setProblem(/already exists|EEXIST/i.test(said(e)) ? `${name} is here already.` : `The folder was not made: ${said(e)}`);
			return;
		}
		if (!done) await go(path);
	};

	/** What Escape leaves first: the folder being named, the question about the file that is there. False when it closes the dialog. */
	const stepBack = () => {
		if (making() === null && taken() === null) return false;
		setMaking(null);
		setTaken(null);
		setProblem("");
		return true;
	};

	const buttonSaid = createMemo(() => (saving ? "Save" : req.mode === "folder" ? `${req.verb} ${baseName(dir()) || dir()}` : "Open"));

	return { listing, places, typed, type, selected, setSelected, problem, busy, waiting, taken, setTaken, making, setMaking, saving, dir, go, start, rows, quiet, crumbs, accept, activate, move, makeFolder, stepBack, buttonSaid, cancel: () => finishOnce(null) };
}

export function PathBrowser(props: { req: PathBrowserRequest; finish: (picked: PickedPath | null) => void }) {
	const req = props.req;
	const pb = createPathBrowserState(req, (picked) => props.finish(picked));
	const listId = createUniqueId();
	const problemId = createUniqueId();
	let box: HTMLInputElement | undefined;
	let list: HTMLDivElement | undefined;
	let trail: HTMLElement | undefined;

	onSettled(() => void pb.start());
	createEffect(
		() => [pb.selected(), pb.rows()] as const,
		([at]) => {
			list?.children[at]?.scrollIntoView({ block: "nearest" });
		},
	);
	// Of a long way, the end is what matters.
	createEffect(
		() => pb.crumbs(),
		() => {
			if (trail) trail.scrollLeft = trail.scrollWidth;
		},
	);
	/** The name it came with is there to be typed over, whichever folder it goes in; its ending stays. One the person typed is left alone. */
	const markName = () => {
		if (!box || !pb.saving || box.value !== req.name) return;
		const dot = req.name.lastIndexOf(".");
		box.setSelectionRange(0, dot > 0 ? dot : req.name.length);
	};
	const back = () => {
		box?.focus();
		markName();
	};
	const to = (path: string) => (void pb.go(path), back());
	const selectedNow = () => pb.rows()[pb.selected()];
	/** The place the folder shown is in: the innermost, since home is in the computer. */
	const place = createMemo(() => pb.places().filter((p) => isInside(p.path, pb.dir())).sort((a, b) => b.path.length - a.path.length)[0]?.path);

	return (
		<Modal class="quickpick quickpick-dialog path-browser" top asked label={req.title} onClose={pb.cancel} onKey={(e) => e.key === "Escape" && pb.stepBack() && (e.preventDefault(), e.stopImmediatePropagation(), back(), true)}>
			<div class="quickpick-head">
				<span class="quickpick-title">{req.title}</span>
				<button type="button" class="quickpick-close" aria-label="Close" title="Close (Escape)" onClick={pb.cancel}>
					<Icon name="close" />
				</button>
			</div>
			<input
				ref={box}
				data-autofocus
				role="combobox"
				aria-label={pb.saving ? "File name" : req.title}
				aria-expanded="true"
				aria-controls={listId}
				aria-activedescendant={selectedNow() ? `${listId}-${pb.selected()}` : undefined}
				aria-describedby={problemId}
				autocomplete="off"
				spellcheck="false"
				placeholder={pb.saving ? "File name, or a path" : "Type to find it here, or a whole path"}
				value={pb.typed()}
				onFocus={markName}
				onInput={(e) => pb.type(e.currentTarget.value)}
				onKeyDown={(e) => {
					if (e.isComposing || e.keyCode === 229) return;
					if (e.key === "ArrowDown") (e.preventDefault(), pb.move(1));
					else if (e.key === "ArrowUp") (e.preventDefault(), pb.move(-1));
					else if (e.key === "PageDown") (e.preventDefault(), pb.move(8));
					else if (e.key === "PageUp") (e.preventDefault(), pb.move(-8));
					else if (e.key === "Enter") {
						e.preventDefault();
						e.stopPropagation();
						const row = selectedNow();
						if (row && !/[\\/~]/.test(pb.saving ? "" : pb.typed())) pb.activate(row);
						else void pb.accept();
					}
				}}
			/>
			<Show when={pb.places().length > 1}>
				<div class="file-browser-roots" role="group" aria-label="Places">
					<For each={pb.places()}>
						{(p) => (
							<button type="button" class={["file-browser-root-pill", { active: place() === p.path }]} aria-pressed={place() === p.path ? "true" : "false"} title={p.path} onClick={() => to(p.path)}>
								{p.name}
							</button>
						)}
					</For>
				</div>
			</Show>
			<nav class="file-browser-crumbs" aria-label="Current folder" ref={trail}>
				<For each={pb.crumbs()}>
					{(crumb, i) => (
						<>
							<Show when={i() > 0}>
								<Icon name="chevron-right" class="file-browser-crumb-sep" />
							</Show>
							<button type="button" class={["file-browser-crumb", { current: i() === pb.crumbs().length - 1 }]} title={crumb.path} onClick={() => to(crumb.path)}>
								{crumb.label}
							</button>
						</>
					)}
				</For>
			</nav>
			<div class="items" role="listbox" id={listId} aria-label="Folders and files" ref={list}>
				<For each={pb.rows()}>
					{(row, i) => (
						<div
							class={["item", { selected: i() === pb.selected(), "path-file": row.kind === "file" && pb.saving }]}
							role="option"
							id={`${listId}-${i()}`}
							aria-selected={i() === pb.selected() ? "true" : "false"}
							onMouseDown={(e) => {
								if (e.button !== 0) return;
								e.preventDefault();
								pb.activate(row);
								back();
							}}
						>
							<Show when={row.kind !== "file"} fallback={<FileMark name={row.name} />}>
								<Icon name={row.kind === "up" ? "arrow-up" : "folder"} class="quick-item-icon" />
							</Show>
							<span class="label">{row.name}</span>
							<Show when={row.kind === "up"}>
								<span class="detail">Up one folder</span>
							</Show>
							<Show when={row.kind === "dir"}>
								<Icon name="chevron-right" class="file-browser-dir-arrow" />
							</Show>
						</div>
					)}
				</For>
			</div>
			<Show when={pb.waiting() ? "The disk is taking its time…" : pb.quiet()}>
				{(said) => (
					<div class="quick-status" role="status">
						{said()}
					</div>
				)}
			</Show>
			<div class="path-browser-foot">
				<div id={problemId} class="path-browser-said" role="alert">
					<Show when={pb.taken()} fallback={<Show when={pb.problem()}>{pb.problem()}</Show>}>
						{(req.replaceNote(pb.taken()!) || `${baseName(pb.taken()!)} is here already. Saving replaces what is in it.`)}
					</Show>
				</div>
				<Show
					when={pb.making() !== null}
					fallback={
						<>
							{/* A folder of the project may be one that is still to be made; one that is opened is there. */}
							<Show when={(pb.saving || (req.mode === "folder" && req.within)) && pb.listing()?.there && !pb.taken()}>
								<button type="button" class="path-browser-new" onClick={() => pb.setMaking("")}>
									<Icon name="new-folder" /> New folder
								</button>
							</Show>
							<span class="spacer" />
							<Show when={pb.taken()}>
								<button type="button" onClick={() => (pb.setTaken(null), back())}>
									Keep it
								</button>
							</Show>
							<Show
								when={pb.taken()}
								fallback={
									<button type="button" class="primary" disabled={!pb.listing()} onClick={() => (void pb.accept(), back())}>
										{pb.buttonSaid()}
									</button>
								}
							>
								<button type="button" class="danger" onClick={() => void pb.accept(true)}>
									Replace
								</button>
							</Show>
						</>
					}
				>
					<input
						class="path-browser-making"
						aria-label={`Name of the new folder in ${baseName(pb.dir())}`}
						placeholder="Name of the new folder"
						autocomplete="off"
						spellcheck="false"
						value={pb.making() ?? ""}
						ref={(el) => queueMicrotask(() => el.focus())}
						onInput={(e) => pb.setMaking(e.currentTarget.value)}
						onKeyDown={(e) => {
							if (e.isComposing || e.keyCode === 229 || e.key !== "Enter") return;
							e.preventDefault();
							e.stopPropagation();
							void pb.makeFolder().then(() => pb.making() === null && back());
						}}
					/>
					<button type="button" onClick={() => (pb.setMaking(null), back())}>
						Cancel
					</button>
					<button type="button" class="primary" onClick={() => void pb.makeFolder().then(() => pb.making() === null && back())}>
						Make folder
					</button>
				</Show>
			</div>
		</Modal>
	);
}
