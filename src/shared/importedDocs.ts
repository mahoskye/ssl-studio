// Where a document goes that is brought into a project (ADR 0124): to the folders that the project has its pages in.
// Its pictures go where the pages around it have theirs, and are linked as those link them. A project whose
// pages know no `[[name]]` is read in other programs too, which know none.
import { fileLinks, isPictureName } from "./docLinks";
import { namePlaces } from "./namedLinks";
import { dirName, isInside, relativePath, resolvePath } from "./paths";

/** How a project keeps its pictures: by their names, or with a link to the folder that they are in. */
export type PictureHabit = { byName: true } | { byName: false; folder: string };

/** The one that is there most often, and of two alike the one that came first. */
const mostOf = (found: readonly string[]): string | undefined => {
	const counts = new Map<string, number>();
	for (const each of found) counts.set(each, (counts.get(each) ?? 0) + 1);
	return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
};

/** So many pages with a picture say how a project keeps them. */
const ENOUGH = 24;
/** The same ones, those far apart first: the first few are from all over. */
const farApart = <T>(all: readonly T[]): T[] => {
	const step = Math.ceil(all.length / ENOUGH);
	return Array.from({ length: step }, (_, first) => all.filter((_, at) => at % step === first)).flat();
};

/**
 * How a new document in `dir` has its pictures, by the Markdown pages there are: the folder that the pages beside it
 * have theirs in, or else the one that most pages have, named from where each is, and else "images" beside it. Reading
 * the links of a page takes some milliseconds, so not all of them are read, and between two there is a `rest`.
 */
export async function pictureHabit(pages: readonly { path: string; text: string }[], dir: string, root: string, rest = async () => {}): Promise<PictureHabit> {
	for (const { text } of pages) {
		if (!text.includes("[[")) continue;
		if (namePlaces(text).length) return { byName: true };
		await rest();
	}
	const withPicture = Map.groupBy(pages.filter(({ text }) => text.includes("![")), ({ path }) => (relativePath(dir, dirName(path)) ? "others" : "beside"));
	for (const some of [withPicture.get("beside") ?? [], farApart(withPicture.get("others") ?? [])]) {
		const folders: string[] = [];
		let found = 0;
		for (const { path, text } of some) {
			if (found === ENOUGH) break;
			const here = dirName(path);
			const theirs = fileLinks(text)
				.filter(({ file }) => isPictureName(file) && !file.startsWith("/"))
				.map(({ file }) => dirName(resolvePath(here, file)))
				.filter((folder) => isInside(root, folder));
			// A folder beside the page is meant from there. One that is reached by going up is that one folder.
			folders.push(...theirs.map((folder) => (isInside(here, folder) ? resolvePath(dir, relativePath(here, folder) || ".") : folder)));
			if (theirs.length) found++;
			await rest();
		}
		const most = mostOf(folders);
		if (most) return { byName: false, folder: most };
	}
	return { byName: false, folder: resolvePath(dir, "images") };
}

/** What the notice of an import says of its pictures: how many there are, and where they went. */
export function picturesSaid(pictures: readonly string[], said: (path: string) => string): string {
	if (!pictures.length) return "";
	const folders = [...new Set(pictures.map(dirName))].map((folder) => said(folder).replaceAll("\\", "/") || ".");
	return `, with ${pictures.length === 1 ? "1 picture" : `${pictures.length} pictures`} in ${folders.join(" and ")}`;
}

/** Pages that a project has for itself, at its top. */
const OF_THE_PROJECT = /^(?:readme|agents|claude|changelog|contributing|license|licence|security)\.(?:md|markdown)$/i;

/**
 * The folders that hold a project's Markdown, by the paths of its files from its top: the one used `last` first, then the
 * one with the most pages. `""` is the project's own folder. Tickets have a form of their own, and what was exported and
 * the templates are no pages.
 */
export function foldersOfPages(files: readonly string[], { last, tickets }: { last?: string | null; tickets?: string } = {}): { folder: string; pages: number }[] {
	const counts = new Map<string, number>();
	for (const path of files) {
		if (!/\.(?:md|markdown)$/i.test(path) || OF_THE_PROJECT.test(path) || /(?:^|\/)(?:exports|templates|\.[^/]+)\//i.test(path) || (tickets && path.startsWith(`${tickets}/`))) continue;
		const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		counts.set(folder, (counts.get(folder) ?? 0) + 1);
	}
	return [...counts].map(([folder, pages]) => ({ folder, pages })).sort((a, b) => Number(b.folder === last) - Number(a.folder === last) || b.pages - a.pages || a.folder.localeCompare(b.folder));
}
