// A folder is open in one window at a time (ADR 0072). Two windows on one folder kept their unsaved text in one
// place, and what the one wrote last took the place of the other's: an hour of work, without a word.
//
// A window holds each folder it has open by a lock the system lets go of when the program ends, however it ends:
// SQLite's own, on an empty file in the app's state folder. So nothing is left to clear away after a crash, and a
// folder is never said to be open where it is not. Another window that wants the folder leaves a file beside the
// lock, and the one that has it comes to the front and takes that file away, which is its answer.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, rmSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, join, resolve } from "node:path";
import { historyKey } from "./history";
import { dirs } from "./paths";
import { resolveRealPath } from "./workspace";

function realOrResolved(path: string): string {
	try {
		return resolveRealPath(resolve(path));
	} catch {
		return resolve(path);
	}
}

/** One name for a folder, however its path is written: the one its unsaved text is kept under. */
const keyOf = (folder: string) => {
	const real = realOrResolved(folder);
	return historyKey(real, real).rootKey;
};

type Folder = { path: string; readOnly?: boolean };

/** The folders a window has to itself: those it can write in. The first takes the documents that have no file yet, so it is held in any case. */
export const foldersToHold = (folders: readonly Folder[], primary: string) => folders.filter((each) => !each.readOnly || each.path === primary).map((each) => each.path);

/** What is said when a folder is open elsewhere, by whether the window that has it answered. */
export const openElsewhere = (folder: string, came: boolean) =>
	came
		? `${basename(folder)} is open in another window, which is now in front.`
		: `${basename(folder)} is open in another window, which does not answer. Close that window, then open the folder here.`;

/** The same in the browser, where a tab cannot be brought to the front. */
export const servedElsewhere = (folder: string) => `${basename(folder)} is open in another SSL Studio in the browser, started on its own. Stop that one, then open the folder here.`;

export class OpenFolders {
	private held = new Map<string, Database>();
	private watcher: FSWatcher | null = null;

	constructor(
		/** Brings this window to the front: another was asked for a folder that is open here. Without it nobody is answered. */
		private readonly toFront?: () => void,
		readonly base = join(dirs.state, "open"),
	) {}

	/**
	 * Holds these folders too. Gives the one that another window has, and then none is newly held. Where no lock can
	 * be made (a state folder that cannot be written) nothing is held and nothing is refused: no unsaved text is kept
	 * there either, and that is said (ADR 0042).
	 */
	hold(folders: readonly string[]): string | null {
		const taken: string[] = [];
		for (const folder of folders) {
			const key = keyOf(folder);
			if (this.held.has(key)) continue;
			const lock = this.lock(key);
			if (lock === "elsewhere") {
				for (const each of taken) this.letGo(each);
				return folder;
			}
			if (!lock) continue;
			this.held.set(key, lock);
			taken.push(key);
		}
		if (this.held.size) this.listen();
		return null;
	}

	/** Lets go of every folder that is not one of these. */
	keepOnly(folders: readonly string[]): void {
		const wanted = new Set(folders.map(keyOf));
		for (const key of [...this.held.keys()]) if (!wanted.has(key)) this.letGo(key);
		if (this.held.size) return;
		this.watcher?.close();
		this.watcher = null;
	}

	/** Asks the window that has this folder to come to the front. True once it has. */
	async ask(folder: string, ms = 2_000): Promise<boolean> {
		const file = join(this.base, `${keyOf(folder)}.ask`);
		try {
			writeFileSync(file, "");
			for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) if (!existsSync(file)) return true;
		} catch {
			return false;
		}
		rmSync(file, { force: true });
		return false;
	}

	private lock(key: string): Database | "elsewhere" | null {
		let db: Database | null = null;
		try {
			mkdirSync(this.base, { recursive: true });
			db = new Database(join(this.base, `${key}.lock`), { create: true });
			db.run("PRAGMA busy_timeout = 0");
			db.run("BEGIN EXCLUSIVE");
			return db;
		} catch (err: any) {
			db?.close();
			return /^SQLITE_(BUSY|LOCKED)/.test(String(err?.code)) ? "elsewhere" : null;
		}
	}

	private letGo(key: string): void {
		// The file stays: taken away here, it could be one that another window has just locked.
		this.held.get(key)?.close();
		this.held.delete(key);
	}

	private listen(): void {
		const toFront = this.toFront;
		if (this.watcher || !toFront) return;
		const answer = () => {
			try {
				const asked = readdirSync(this.base).filter((name) => name.endsWith(".ask") && this.held.has(name.slice(0, -4)));
				if (!asked.length) return;
				toFront();
				for (const name of asked) rmSync(join(this.base, name), { force: true });
			} catch {
				// The asker says that this window did not answer.
			}
		};
		try {
			this.watcher = watch(this.base, { persistent: false }, answer);
			this.watcher.on("error", () => {});
			answer(); // Asked between the lock and the watching.
		} catch {
			this.watcher = null;
		}
	}
}
