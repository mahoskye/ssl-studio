// The folders of the whole disk, for the app's own browse dialog (ADR 0092). The framework has a dialog of the
// system's to open a file or a folder and none to save one, and a browser tab has neither.
//
// Everything here waits on the disk without holding this process up: a drive of the network may take seconds.
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, posix, win32 } from "node:path";
import type { Browsed, BrowsePlace } from "../shared/protocol";
import { saveReplacing } from "./atomic";

/** More than this and a folder is not read through by eye: the rest is counted, and typing a name still finds it. */
const MOST = 5000;

const isFolder = (path: string) =>
	stat(path).then(
		(s) => s.isDirectory(),
		() => false,
	);

/** False when the disk has not said within `ms`: a drive that is away is not waited for. */
const within = (answer: Promise<boolean>, ms: number) => Promise.race([answer, new Promise<boolean>((done) => setTimeout(() => done(false), ms).unref?.())]);

/** What the system itself does not show: dot files, and what Windows keeps for itself at the top of a drive or a home. */
export const isHiddenName = (name: string, platform: NodeJS.Platform = process.platform): boolean =>
	name.startsWith(".") || (platform === "win32" && /^(?:\$|ntuser\.|desktop\.ini$|thumbs\.db$|system volume information$|recovery$|dumpstack\.log|pagefile\.sys$|hiberfil\.sys$|swapfile\.sys$)/i.test(name));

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
			return at ? at.replace(/^\$HOME(?=\/|$)/, home) : join(home, name);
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
	const at = paths.resolve(said);
	const found = await stat(at).catch((e: any) => {
		if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
		throw new Error(refused(at, e));
	});
	if (!found) return { path: at, there: false, entries: [], more: 0 };
	if (!found.isDirectory()) return { path: paths.dirname(at), there: true, file: paths.basename(at), ...(await inside(paths.dirname(at), paths, platform)) };
	return { path: at, there: true, ...(await inside(at, paths, platform)) };
}

const refused = (path: string, e: any) => (e?.code === "EACCES" || e?.code === "EPERM" ? `You are not allowed to look into ${path}.` : `${path} cannot be read: ${e?.message ?? e}`);

async function inside(at: string, paths: typeof posix, platform: NodeJS.Platform): Promise<Pick<Browsed, "entries" | "more">> {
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
	return { entries: all.slice(0, MOST), more: Math.max(0, all.length - MOST) };
}

/** Fails when it is there already, as the dialog says then. */
export const newFolderOutside = (path: string) => mkdir(path);

/** Writes a file where the person said, outside any folder that is open. Whole or not at all, as a save is. */
export async function writeOutside(path: string, data: string | Uint8Array): Promise<void> {
	const paths = process.platform === "win32" ? win32 : posix;
	await mkdir(paths.dirname(path), { recursive: true });
	if (await isFolder(path)) throw new Error(`${path} is a folder.`);
	// Through a link, to the file it leads to: the link stays one.
	const target = await realpath(path).catch(() => path);
	const temp = `${target}.${randomUUID()}.tmp`;
	try {
		await writeFile(temp, data);
		await saveReplacing(temp, target);
	} finally {
		await rm(temp, { force: true }).catch(() => {});
	}
}
