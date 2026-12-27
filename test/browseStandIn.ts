// The browse dialog, for a test that puts its own answers in the dialogs' place: what is asked with its title is
// answered as a question is, with a path from the project's folder or a whole one, and what the dialog itself
// refuses comes back as if it had been closed.
import { wayFrom, withAnyEnding, withEnding } from "../src/shared/browsePath";
import { isInside, joinPath } from "../src/shared/paths";
import type { PathBrowserOptions } from "../src/view/dialogQueue";

type Ask = (title: string, value?: string) => Promise<string | null | undefined> | string | null | undefined;

export const browseByAsking = (ask: Ask) => async (options: PathBrowserOptions): Promise<{ path: string; replacing: boolean } | null> => {
	const save = options.mode === "save";
	const said = (await ask(options.title, save ? joinPath(options.dir, options.name ?? "") : options.dir))?.trim();
	if (!said) return null;
	const named = !save ? said : options.ending ? withAnyEnding(said, options.ending) : withEnding(said, options.endings ?? []);
	// A name alone goes in the folder that the dialog opens in, as it does there.
	const path = wayFrom(!/[\\/]/.test(said) ? options.dir : (options.within?.[0]?.path ?? options.places?.[0]?.path ?? options.dir), named);
	const outside = options.within && !options.within.some((folder) => isInside(folder.path, path));
	return outside || options.problem?.(path) ? null : { path, replacing: false };
};

/** A stand-in for `dialogs.tsx` with the browse dialog answered by its own `ask`. */
export const withBrowse = <T extends { ask: (...args: any[]) => any }>(exports: T) => ({ ...exports, browsePath: browseByAsking((title, value) => exports.ask(title, value)) });
