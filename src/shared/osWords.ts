// The system's own names for its things: what is thrown away goes to the Recycle Bin on Windows, and files are shown
// in File Explorer. The app said "trash" and "File Manager" everywhere, which are the names Linux desktops use.

export function osWords(platform: string) {
	const windows = /^win/i.test(platform);
	const mac = /^(mac|darwin|iphone|ipad)/i.test(platform);
	return {
		/** After "to" or "in" within a sentence. */
		theBin: windows ? "the Recycle Bin" : "the trash",
		/** The same where the sentence is short: "Moved a.ssl to trash". */
		bin: windows ? "the Recycle Bin" : "trash",
		moveToBin: windows ? "Move to Recycle Bin" : "Move to trash",
		/** The verb on a button. */
		binVerb: windows ? "Recycle" : "Trash",
		fileManager: windows ? "File Explorer" : mac ? "Finder" : "File Manager",
	};
}

/** This machine's. */
export const OS = osWords(typeof navigator === "undefined" ? "" : (navigator.platform ?? ""));

/** A path with its drive as Windows writes it, "C:\\Labs": the editor's own form of a path has a small letter there. */
export const shownPath = (path: string) => path.replace(/^[a-z](?=:[\\/])/, (drive) => drive.toUpperCase());
