// What the system itself prefers, asked of the system: a web view does not
// always know. On Linux a GTK web view takes its light or dark from GTK's own
// settings, which a desktop may leave alone while it tells every other
// program, through the settings portal, that it prefers dark.
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

async function run(cmd: string[], timeoutMs: number): Promise<string | null> {
	try {
		const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore" });
		let timer: ReturnType<typeof setTimeout> | undefined;
		let killTimer: ReturnType<typeof setTimeout> | undefined;
		void proc.exited.finally(() => {
			if (killTimer !== undefined) clearTimeout(killTimer);
		});
		const timeout = new Promise<null>((resolve) => {
			timer = setTimeout(() => {
				try {
					proc.kill();
				} catch {
					// Already exited.
				}
				killTimer = setTimeout(() => {
					try {
						proc.kill("SIGKILL");
					} catch {
						// Already exited.
					}
				}, 250);
				killTimer.unref?.();
				resolve(null);
			}, timeoutMs);
		});
		const stdout = new Response(proc.stdout).text().catch(() => "");
		try {
			return await Promise.race([
				Promise.all([stdout, proc.exited]).then(([out, code]) => (code === 0 ? out : null)),
				timeout,
			]);
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
	} catch {
		return null;
	}
}

/** Short TTL for Linux freedesktop portal dark-theme queries (Q6). */
export const SYSTEM_DARK_CACHE_TTL_MS = 10_000;

let cachedSystemDark: { value: boolean | undefined; expiresAt: number } | null = null;
let systemDarkInFlight: Promise<boolean | undefined> | null = null;

/** Clears cached `systemPrefersDark()` state (used by deterministic tests). */
export function resetSystemDarkCache(): void {
	cachedSystemDark = null;
	systemDarkInFlight = null;
}

export type SystemPrefersDarkOptions = {
	platform?: NodeJS.Platform;
	ttlMs?: number;
	now?: () => number;
	bypassCache?: boolean;
	query?: () => Promise<boolean | undefined>;
};

/**
 * Whether the system prefers a dark appearance: true or false when it says,
 * undefined when it has no preference, cannot be asked, or is not Linux (where
 * the web view's own answer is the system's). Deduplicates in-flight queries
 * and caches results for a short TTL (`SYSTEM_DARK_CACHE_TTL_MS`) so rapid
 * `loadInfo()` calls do not pile up `gdbus` spawns.
 */
export async function systemPrefersDark(options: SystemPrefersDarkOptions = {}): Promise<boolean | undefined> {
	const platform = options.platform ?? process.platform;
	if (platform !== "linux") return undefined;
	const now = options.now ?? Date.now;
	const ttlMs = options.ttlMs ?? SYSTEM_DARK_CACHE_TTL_MS;
	if (!options.bypassCache) {
		if (cachedSystemDark && now() < cachedSystemDark.expiresAt) return cachedSystemDark.value;
		if (systemDarkInFlight) return systemDarkInFlight;
	}
	const runQuery =
		options.query ??
		(async () => {
			const out = await run(
				[
					"gdbus",
					"call",
					"--session",
					"--dest",
					"org.freedesktop.portal.Desktop",
					"--object-path",
					"/org/freedesktop/portal/desktop",
					"--method",
					"org.freedesktop.portal.Settings.Read",
					"org.freedesktop.appearance",
					"color-scheme",
				],
				1500,
			);
			return out === null ? undefined : portalScheme(out);
		});
	const pending = runQuery()
		.then((value) => {
			if (!options.bypassCache && ttlMs > 0) {
				cachedSystemDark = { value, expiresAt: now() + ttlMs };
			}
			return value;
		})
		.catch(() => undefined)
		.finally(() => {
			if (systemDarkInFlight === pending) systemDarkInFlight = null;
		});
	if (!options.bypassCache) systemDarkInFlight = pending;
	return pending;
}

/** The portal's answer read: 1 is "prefer dark", 2 is "prefer light", 0 is no preference. */
export function portalScheme(answer: string): boolean | undefined {
	const value = /uint32 (\d+)/.exec(answer)?.[1];
	return value === "1" ? true : value === "2" ? false : undefined;
}

/** Builds the OS command to open a file in its default application without invoking a shell. */
export function openFileCommand(platform: NodeJS.Platform, filePath: string): string[] {
	if (platform === "darwin") return ["open", filePath];
	if (platform === "win32") return ["rundll32.exe", "url.dll,FileProtocolHandler", filePath];
	return ["xdg-open", filePath];
}

/** Encodes a local path as a file:// URI safe inside a single-quoted GVariant array literal. */
export function fileUriForDbus(filePath: string): string {
	return pathToFileURL(filePath).href.replace(/'/g, "%27");
}

/** Opens a workspace-validated file path in the OS default application without shell interpolation. */
export async function openInSystemApp(filePath: string): Promise<void> {
	const proc = Bun.spawn(openFileCommand(process.platform, filePath), { stdout: "ignore", stderr: "ignore" });
	proc.unref();
}

/**
 * The one word Explorer is given to open a folder with a file selected in it: `/select,"<path>"`. Explorer reads
 * its command line itself, and there a comma ends a word unless it is inside quotes. Given as a word of its own,
 * the path was put in quotes only when it had a space in it, so `a,b.txt` was cut at its comma and nothing was
 * selected. Here the path is in quotes whatever is in it, which is why the line must reach Explorer as written
 * (`windowsVerbatimArguments`): quoted for it a second time, the quotes would arrive with backslashes before them.
 */
export function explorerSelectArgument(filePath: string): string {
	// Strip quotes and control chars (illegal in Windows filenames) and normalize slashes for Explorer.
	const path = filePath.replace(/["\r\n\0]/g, "").replace(/\//g, "\\");
	// A drive's root always keeps its trailing backslash (`C:` alone means CWD on C:) and needs no quotes.
	if (/^[A-Za-z]:\\?$/.test(path)) return `/select,${path.slice(0, 2)}\\`;
	// A backslash before the closing quote can be read as part of the quote; a folder is the same without it.
	return `/select,"${path.replace(/\\+$/, "")}"`;
}

/** Builds the OS command to reveal/highlight a file on macOS or Windows without shell interpolation. */
export function revealFileCommand(platform: "darwin" | "win32", filePath: string): string[] {
	if (platform === "darwin") return ["open", "-R", filePath];
	return ["explorer.exe", explorerSelectArgument(filePath)];
}

/** Reveals/highlights a workspace-validated file path in the OS file manager without shell interpolation. */
export async function revealPathInFileManager(filePath: string): Promise<void> {
	if (process.platform === "darwin" || process.platform === "win32") {
		// On Windows the command is a line written out for Explorer, quotes and all: it is passed as written.
		const proc = Bun.spawn(revealFileCommand(process.platform, filePath), { stdout: "ignore", stderr: "ignore", windowsVerbatimArguments: process.platform === "win32" });
		proc.unref();
		return;
	}
	// Linux: try freedesktop FileManager1 ShowItems first, fall back to opening the parent folder.
	try {
		const fileUri = fileUriForDbus(filePath);
		const dbus = Bun.spawn(
			[
				"gdbus",
				"call",
				"--session",
				"--dest",
				"org.freedesktop.FileManager1",
				"--object-path",
				"/org/freedesktop/FileManager1",
				"--method",
				"org.freedesktop.FileManager1.ShowItems",
				`['${fileUri}']`,
				"",
			],
			{ stdout: "ignore", stderr: "ignore" },
		);
		let timer: ReturnType<typeof setTimeout> | undefined;
		let killTimer: ReturnType<typeof setTimeout> | undefined;
		void dbus.exited.finally(() => {
			if (killTimer !== undefined) clearTimeout(killTimer);
		});
		try {
			const code = await Promise.race([
				dbus.exited,
				new Promise<number>((resolve) => {
					timer = setTimeout(() => {
						try {
							dbus.kill();
						} catch {
							// Already exited.
						}
						killTimer = setTimeout(() => {
							try {
								dbus.kill("SIGKILL");
							} catch {
								// Already exited.
							}
						}, 250);
						killTimer.unref?.();
						resolve(1);
					}, 1200);
				}),
			]);
			if (code === 0) return;
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
	} catch {
		// Fallback below.
	}
	const fallback = Bun.spawn(["xdg-open", dirname(filePath)], { stdout: "ignore", stderr: "ignore" });
	fallback.unref();
}
