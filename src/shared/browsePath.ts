// What is typed into the browse dialog (ADR 0092): a name, or a path. No disk here.
import { resolvePath } from "./paths";

/** Whether what was typed is a way somewhere, and not only a name; whether it starts from the top; and whether from "~". */
export function splitTyped(text: string): { path: boolean; whole: boolean; home: boolean } {
	const plain = text.trim().replace(/^["']/, "");
	const home = /^~(?:[\\/]|$)/.test(plain);
	const whole = home || /^(?:[a-z]:[\\/]|[\\/])/i.test(plain);
	return { path: whole || /[\\/]/.test(plain) || plain === "..", whole, home };
}

/**
 * Where a typed way leads from the folder shown. A share of the network and a path with its drive stand for
 * themselves; "\\folder" is on the drive that is shown; one from "~" is left for the backend, which knows whose it is.
 */
export function wayFrom(dir: string, text: string): string {
	const plain = text.trim().replace(/^(["'])(.*)\1$/, "$2");
	const way = splitTyped(plain);
	if (!way.whole) return resolvePath(dir, plain);
	const drive = /^[a-z]:/i.exec(dir)?.[0];
	return !way.home && drive && /^[\\/](?![\\/])/.test(plain) ? resolvePath(`${drive}\\`, plain) : plain;
}

/** The name with an ending the file may have: its own where that is one of them, else the first. */
export function withEnding(name: string, endings: readonly string[]): string {
	const plain = name.trim();
	return !endings.length || endings.some((ending) => plain.toLowerCase().endsWith(ending) && plain.length > ending.length) ? plain : `${plain}${endings[0]}`;
}

/** The name with `ending` where it has none at all: "Notes" is Notes.md, "Notes.txt" stays. */
export const withAnyEnding = (name: string, ending: string): string => (/[^.]\.[^.\s]+$/.test(name.trim()) ? name.trim() : `${name.trim()}${ending}`);

/** Why no file or folder can have this name on every system, or nothing. */
export function nameTrouble(name: string): string {
	if (/[<>:"|?*\\/\x00-\x1f\x7f]/.test(name)) return `A name cannot have any of these in it: < > : " | ? * \\ /`;
	if (/[. ]$/.test(name)) return "A name cannot end in a full stop or a blank on Windows.";
	if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(name)) return `Windows keeps the name ${name.replace(/\..*$/, "")} for itself.`;
	if (/^\.git$/i.test(name)) return "Nothing is written into Git's own folder (.git).";
	return "";
}

/** The app's own folder and Git's are no place to keep a document. */
export const isHiddenPathName = (name: string): boolean => /^\.(?:git|ssl-studio)$/i.test(name);
