import { toggleMarks } from "../src/shared/markdownMarks";

/** A text after the key for bold and its like was pressed with these places chosen, and what is chosen then. */
export function toggledAt(text: string, places: readonly { from: number; to: number }[], marker: string) {
	const { edits, chosen } = toggleMarks(text, places, marker);
	let [now, at] = ["", 0];
	for (const { from, to, insert } of edits) {
		if (from < at) throw new Error(`Edits reach into each other: ${JSON.stringify({ text, places, marker, edits })}`);
		now += text.slice(at, from) + insert;
		at = to;
	}
	return { text: now + text.slice(at), chosen, edits };
}

/** The same with one place. */
export function toggled(text: string, from: number, to: number, marker: string) {
	const after = toggledAt(text, [{ from, to }], marker);
	return { text: after.text, sel: [after.chosen[0]!.from, after.chosen[0]!.to] as [number, number] };
}
