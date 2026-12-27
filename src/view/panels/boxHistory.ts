import { recall, remember } from "../graph/canvas";

const KEPT = 25;

/**
 * What a box held before, brought back with ArrowUp and ArrowDown as in VS Code's search boxes. The first step back
 * is to what was there before the text that is in the box now, and the way back is the one there was when it was
 * begun: what is brought back is searched for, and written down again, while the next step is still to come.
 */
export function boxHistory(key: string) {
	const read = (): string[] => {
		try {
			const parsed: unknown = JSON.parse(recall(key) ?? "[]");
			return Array.isArray(parsed) ? parsed.filter((one): one is string => typeof one === "string" && one.trim().length > 0).slice(0, KEPT) : [];
		} catch {
			return [];
		}
	};
	let kept = read();
	/** Begun with ArrowUp: what there is to go back to, how far it has gone, and what the box held then. */
	let way: { list: string[]; at: number; draft: string } | null = null;
	return {
		/** Ends the way back: something was typed, asked for from elsewhere, or searched for with Enter. */
		leave: () => void (way = null),
		add(text: string) {
			if (!text.trim() || kept[0] === text) return;
			kept = [text, ...kept.filter((one) => one !== text)].slice(0, KEPT);
			remember(key, JSON.stringify(kept));
		},
		/** The text one step back, or undefined when there is none before it. */
		older(now: string): string | undefined {
			const from = way ?? { list: kept.filter((one) => one !== now), at: -1, draft: now };
			const text = from.list[from.at + 1];
			if (text !== undefined) way = { ...from, at: from.at + 1 };
			return text;
		},
		/** The text one step forward, at last what was in the box at first; undefined when nobody went back. */
		newer(): string | undefined {
			if (!way) return undefined;
			way.at--;
			const text = way.at < 0 ? way.draft : way.list[way.at]!;
			if (way.at < 0) way = null;
			return text;
		},
	};
}
