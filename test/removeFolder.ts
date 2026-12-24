// Removes a folder a stopped process worked in. Windows keeps such a folder for some milliseconds after the process
// has ended, and Bun's own `maxRetries` does not try again for that (EBUSY, Bun 1.4.4).
import { rmSync } from "node:fs";

export function removeFolder(folder: string, ms = 5_000): void {
	for (const end = Date.now() + ms; ; Bun.sleepSync(20)) {
		try {
			return rmSync(folder, { recursive: true, force: true });
		} catch (err: any) {
			if (Date.now() > end || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(err?.code)) throw err;
		}
	}
}
