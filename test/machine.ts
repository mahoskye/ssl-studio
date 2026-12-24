// What a test needs of the system it runs on, so that every test asks something on every one of them. "Not on Windows"
// kept tests from running there that pass there, and one of them would have told that a save took away the access
// somebody had given to a file. A test left out counts as failed (scripts/test.ts).
import { dlopen } from "bun:ffi";
import { chmodSync, mkdtempSync, openSync, closeSync, existsSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const windows = process.platform === "win32";

/** The one user for whom no permission holds. */
export const isRoot = !windows && process.getuid?.() === 0;

/** An administrator's shell, as over SSH or on a build server, may pass over what a file denies. A developer's may not, so this gives it up. */
if (windows) {
	const { OpenProcessToken, LookupPrivilegeValueW, AdjustTokenPrivileges } = dlopen("advapi32.dll", {
		OpenProcessToken: { args: ["ptr", "u32", "ptr"], returns: "i32" },
		LookupPrivilegeValueW: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
		AdjustTokenPrivileges: { args: ["u64", "i32", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
	}).symbols;
	const { GetCurrentProcess } = dlopen("kernel32.dll", { GetCurrentProcess: { args: [], returns: "ptr" } }).symbols;
	const token = new BigUint64Array(1);
	OpenProcessToken(GetCurrentProcess(), 0x28, token);
	for (const name of ["SeBackupPrivilege", "SeRestorePrivilege"]) {
		const one = new Uint8Array(16);
		new DataView(one.buffer).setUint32(0, 1, true);
		LookupPrivilegeValueW(null, Buffer.from(`${name}\0`, "utf16le"), one.subarray(4));
		AdjustTokenPrivileges(token[0]!, 0, one, 0, null, null);
	}
}

function tried(work: (dir: string) => void): boolean {
	const dir = mkdtempSync(join(tmpdir(), "ssl-studio-machine-"));
	try {
		work(dir);
		return true;
	} catch {
		return false;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Links to files, and links whose target is not a whole path. For a folder, `linkFolder` needs nothing. On Windows a user makes them with developer mode on, or as administrator. */
export const canLink = tried((dir) => {
	writeFileSync(join(dir, "file"), "x");
	symlinkSync(join(dir, "file"), join(dir, "to-file"), "file");
	symlinkSync(dir, join(dir, "to-dir"), "dir");
});

/** A link to a folder, of the kind every Windows user may make: a junction, whose target is a whole path. */
export const linkFolder = (target: string, at: string) => symlinkSync(target, at, windows ? "junction" : "dir");

function icacls(path: string, ...change: string[]): string {
	const ran = Bun.spawnSync(["icacls", path, ...change], { stdout: "pipe", stderr: "pipe" });
	if (ran.exitCode !== 0) throw new Error(`icacls ${change.join(" ")}: ${ran.stderr}${ran.stdout}`);
	return ran.stdout.toString();
}

/** Denies everyone what is asked, by the name every Windows knows them by, and gives what undoes it. */
function deny(path: string, what: string): () => void {
	icacls(path, "/deny", `*S-1-1-0:${what}`);
	return () => void icacls(path, "/remove:d", "*S-1-1-0");
}

function closed(path: string, mode: number): () => void {
	const before = statSync(path).mode & 0o777;
	chmodSync(path, mode);
	return () => chmodSync(path, before);
}

/**
 * Lets the folder take no new file, as one given to be read only does, and gives what undoes it. Windows keeps no such
 * thing in the folder's mode: there everyone is denied adding a file.
 */
export const takesNoNewFile = (folder: string): (() => void) => (windows ? deny(folder, "(WD,AD)") : closed(folder, 0o555));

/** Lets nothing in the folder be deleted, and gives what undoes it. */
export const keepsItsFiles = (folder: string): (() => void) => (windows ? deny(folder, "(OI)(CI)(DE,DC)") : closed(folder, 0o555));

/** Lets nobody read the file, or list the folder, and gives what undoes it. */
export const unreadable = (path: string): (() => void) => (windows ? deny(path, "(RD)") : closed(path, 0));

/** Whether that holds for this user. */
export const canRefuseNewFiles =
	!isRoot &&
	!tried((dir) => {
		const allow = takesNoNewFile(dir);
		try {
			closeSync(openSync(join(dir, "new"), "wx"));
		} finally {
			allow();
		}
	});

/** Who may do what with the file: its mode, or on Windows its list. Two files with the same access give the same text. */
export const access = (path: string): string =>
	windows
		? [...icacls(path).replaceAll(path, "").matchAll(/^\s*(.*:\(.*\))\s*$/gm)].map((line) => line[1]).join("\n")
		: (statSync(path).mode & 0o777).toString(8);

/** Gives the file an access of its own, as somebody does by hand, and says what it is: `mode`, or on Windows read for guests. */
export function giveAccess(path: string, mode: number): string {
	const before = access(path);
	if (windows) icacls(path, "/grant", "*S-1-5-32-546:(R)");
	else chmodSync(path, mode);
	const now = access(path);
	if (now === before) throw new Error(`${path} had that access already`);
	return now;
}

/** Whether nobody but the user may open the file: on Windows, nobody but them, the system and its administrators. */
export function theirsAlone(path: string): boolean {
	if (!windows) return (statSync(path).mode & 0o777) === 0o600;
	const said = Bun.spawnSync(["powershell", "-NoProfile", "-Command", `[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; (Get-Acl -LiteralPath '${path.replaceAll("'", "''")}').Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value }`]);
	const [user, ...named] = said.stdout.toString().trim().split(/\s+/);
	return named.length > 0 && named.every((who) => who === user || who === "S-1-5-18" || who === "S-1-5-32-544");
}

/** Makes the empty folder tell `a` from `A`, where the system can, and says whether it does. */
export function tellsCaseApart(folder: string): boolean {
	if (windows) Bun.spawnSync(["fsutil", "file", "setCaseSensitiveInfo", folder, "enable"]);
	const probe = join(folder, "case-probe");
	writeFileSync(probe, "");
	const apart = !existsSync(join(folder, "CASE-PROBE"));
	rmSync(probe);
	return apart;
}
