// The folders of the whole disk, for the app's own browse dialog (ADR 0092). The framework has a dialog of the
// system's to open a file or a folder and none to save one, and a browser tab has neither.
//
// Everything here waits on the disk without holding this process up: a drive of the network may take seconds.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, mkdir, open, readdir, readFile, readlink, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, resolve, win32 } from "node:path";
import { isLockFile } from "../shared/docSections";
import type { Browsed, BrowseEntry, BrowsePlace } from "../shared/protocol";
import { heldElsewhere, heldError, heldNote, saveReplacing } from "./atomic";

/** More than this and a folder is not read through by eye: the rest is counted, and typing a name still finds it. */
const MOST = 5000;

const isFolder = (path: string) =>
	stat(path).then(
		(s) => s.isDirectory(),
		() => false,
	);

/** False when the disk has not said within `ms`: a drive that is away is not waited for. */
const within = (answer: Promise<boolean>, ms: number) => Promise.race([answer, new Promise<boolean>((done) => setTimeout(() => done(false), ms).unref?.())]);

/** What the system itself does not show: dot files, what Office keeps beside an open document, and what Windows keeps for itself at the top of a drive or a home. */
export const isHiddenName = (name: string, platform: NodeJS.Platform = process.platform): boolean =>
	name.startsWith(".") || isLockFile(name) || (platform === "win32" && /^(?:\$|ntuser\.|desktop\.ini$|thumbs\.db$|system volume information$|recovery$|dumpstack\.log|pagefile\.sys$|hiberfil\.sys$|swapfile\.sys$)/i.test(name));

/** A path as a person writes one: in quotes when it was copied, from "~" for their own folder. */
export function pathAsTyped(said: string, home = homedir()): string {
	const plain = said.trim().replace(/^(["'])(.*)\1$/, "$2");
	return plain === "~" ? home : /^~[\\/]/.test(plain) ? join(home, plain.slice(2)) : plain;
}

/** The folders a person keeps things in, by the names their system gives them. */
async function ownFolders(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<string[]> {
	const usual = ["Desktop", "Documents", "Downloads"];
	if (platform === "linux") {
		// Linux names them in the person's language, and says where they are in a file.
		const said = await readFile(join(env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, ".config"), "user-dirs.dirs"), "utf8").catch(() => "");
		return usual.map((name) => {
			const at = new RegExp(`^XDG_${name === "Downloads" ? "DOWNLOAD" : name.toUpperCase()}_DIR="(.*)"`, "m").exec(said)?.[1];
			// "$HOME/" is how a person without such a folder says so: it is home then, however it ends.
			return at ? resolve(at.replace(/^\$HOME(?=\/|$)/, home)) : join(home, name);
		});
	}
	// OneDrive takes the desktop and the documents over, and leaves the old folders behind, often empty.
	const cloud = platform === "win32" ? env.OneDrive : undefined;
	return Promise.all(usual.map(async (name) => (cloud && (await isFolder(join(cloud, name))) ? join(cloud, name) : join(home, name))));
}

export async function places(home = homedir(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Promise<BrowsePlace[]> {
	const own = await ownFolders(home, platform, env);
	const letters = platform === "win32" ? [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => `${letter}:\\`) : [];
	const [ownThere, drivesThere] = await Promise.all([
		Promise.all(own.map((path) => within(isFolder(path), 800))),
		Promise.all(letters.map((path) => within(isFolder(path), 800))),
	]);
	return [
		{ name: "Home", path: home },
		...own.filter((path, i) => ownThere[i] && path !== home).map((path) => ({ name: basename(path), path })),
		...(platform === "win32" ? letters.filter((_, i) => drivesThere[i]).map((path) => ({ name: path.slice(0, 2), path })) : [{ name: "Computer", path: "/" }]),
	];
}

/** What a folder holds, folders first. One that is not there says so and is no error: what is saved in it makes it. */
export async function browse(dir: string | undefined, home = homedir(), platform: NodeJS.Platform = process.platform): Promise<Browsed> {
	const said = dir ? pathAsTyped(dir, home) : home;
	const paths = platform === "win32" ? win32 : posix;
	// "\folder" stands on whichever drive this process was started on, which nobody can see.
	if (!paths.isAbsolute(said) || (platform === "win32" && /^[\\/](?![\\/])/.test(said))) throw new Error(`${said} is not a whole path.`);
	const at = await asNamed(paths.resolve(said));
	const found = await stat(at).catch((e: any) => {
		if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
		throw new Error(refused(at, e));
	});
	if (!found) return { path: at, there: false, entries: [], more: 0 };
	if (!found.isDirectory()) {
		return { path: paths.dirname(at), there: true, file: paths.basename(at), ...listed(await inside(paths.dirname(at), paths, platform)) };
	}
	return { path: at, there: true, ...listed(await inside(at, paths, platform)) };
}

/**
 * A path in the capitals the disk has it in: Windows and macOS find a file whatever the capitals, and one opened by two
 * spellings is two files to everything that goes by the path. A link on the way, and a folder that Windows has a short
 * name for too (C:\Users\RUNNER~1), stay as they were asked for.
 */
async function asNamed(at: string): Promise<string> {
	const [dir, name] = [dirname(at), basename(at)];
	const real = await realpath(at).catch(() => null);
	if (dir === at) return real && alike(real, at) ? real : at;
	const above = await asNamed(dir);
	const own = real !== null && alike(basename(real), name) && alike(dirname(real), await realpath(dir).catch(() => ""));
	return join(above, own ? basename(real) : name);
}
const alike = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const listed = (all: BrowseEntry[]): Pick<Browsed, "entries" | "more"> => ({ entries: all.slice(0, MOST), more: Math.max(0, all.length - MOST) });

const NOT_ALLOWED = new Set(["EACCES", "EPERM", "EROFS"]);
const refused = (path: string, e: any) => (e?.code === "EACCES" || e?.code === "EPERM" ? `You are not allowed to look into ${path}.` : `${path} cannot be read: ${e?.message ?? e}`);

async function inside(at: string, paths: typeof posix, platform: NodeJS.Platform): Promise<BrowseEntry[]> {
	const found = await readdir(at, { withFileTypes: true }).catch((e: any) => {
		throw new Error(refused(at, e));
	});
	const all = await Promise.all(
		found.map(async (d) => {
			const path = paths.join(at, d.name);
			// A link is what it leads to.
			const dir = d.isDirectory() || (d.isSymbolicLink() && (await isFolder(path)));
			return { name: d.name, path, kind: dir ? ("dir" as const) : ("file" as const), ...(isHiddenName(d.name, platform) ? { hidden: true } : {}) };
		}),
	);
	all.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.kind === "dir" ? -1 : 1));
	return all;
}

/** Fails when it is there already, as the dialog says then. */
export const newFolderOutside = (path: string) => mkdir(path);

/**
 * Where a path leads once every link on the way is followed, the part of it that is not there yet left as it is. A link
 * to what is not there is one too: taken for a new name, it was written over.
 */
export async function leadsTo(path: string, followed = 0): Promise<string> {
	const paths = process.platform === "win32" ? win32 : posix;
	if (followed > 40) throw new Error(`${path} is a link that leads in a circle.`);
	const rest: string[] = [];
	for (let at = path; ; at = paths.dirname(at)) {
		const real = await realpath(at).catch(() => null);
		if (real) return paths.join(real, ...rest);
		const link = await readlink(at).catch(() => null);
		if (link !== null) return leadsTo(paths.join(paths.resolve(await leadsTo(paths.dirname(at), followed + 1), link), ...rest), followed + 1);
		if (paths.dirname(at) === at) return path;
		rest.unshift(paths.basename(at));
	}
}

/** Of a file that has come since the person was asked where to save. */
export const thereAlready = (name: string) => `${name} is there already, and was left as it is. Save again to be asked about it.`;

/**
 * Writes a file where the person said, outside any folder that is open, as carefully as one in the project is saved:
 * whole or not at all, not over a file that is read-only, with the permissions the old one had, and under every name it
 * has. `replace` is their yes to what is there; without it a file that has come since is left alone.
 */
export async function writeOutside(path: string, data: string | Uint8Array, replace: boolean): Promise<void> {
	const paths = process.platform === "win32" ? win32 : posix;
	const target = await leadsTo(path);
	const name = paths.basename(path);
	const old = await stat(target).catch(() => null);
	if (old?.isDirectory()) throw new Error(`${path} is a folder.`);
	if (old && !replace) throw new Error(thereAlready(name));
	if (old) {
		await access(target, constants.W_OK).catch(() => {
			throw new Error(`${name} is read-only: it is not written over from here. Make the file writable, then save again.`);
		});
	}
	if (old && old.nlink > 1) {
		// A new file in its place would leave its other names with the old text.
		const file = await open(target, "r+");
		try {
			await file.truncate(0);
			await file.writeFile(data);
		} finally {
			await file.close();
		}
		return;
	}
	const folder = paths.dirname(target);
	const temp = paths.join(folder, `.${randomUUID()}.tmp`);
	// The folder by the name it was asked for, unless a link leads to another one.
	const shown = async () => ((await leadsTo(paths.dirname(path)).catch(() => "")) === folder ? paths.dirname(path) : folder);
	try {
		await mkdir(folder, { recursive: true })
			.then(() => writeFile(temp, data, { flag: "wx" }))
			.catch(async (e) => {
				throw NOT_ALLOWED.has(e?.code) ? heldError(`${name} was not saved: you are not allowed to make files in ${await shown()}.`, e) : e;
			});
		if (old) await chmod(temp, old.mode & 0o7777).catch(() => {});
		await saveReplacing(temp, target).catch(async (e) => {
			throw old && heldElsewhere(e) ? heldError(heldNote(name, "saved"), e) : NOT_ALLOWED.has(e?.code) ? heldError(`${name} was not saved: you are not allowed to change ${await shown()}.`, e) : e;
		});
	} finally {
		await rm(temp, { force: true }).catch(() => {});
	}
}
