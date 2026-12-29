// Where the rows of a table are once somebody else has written its file. What is chosen goes along with its row, or the next
// letter is typed into another one.

type Row = readonly { text: string }[];

/** The rows that share a name, by that name. */
function byName(rows: readonly Row[], nameOf: (row: Row) => string): Map<string, number[]> {
	return Map.groupBy(rows.keys(), (i) => nameOf(rows[i]!));
}
const said = (cells: Row) => JSON.stringify(cells.map(({ text }) => text.trim()));

/** `names`: how many of the first columns name a row (`csvKeyColumns`). With none, a row is told by all that it says. */
export function rowsAfter(before: readonly Row[], after: readonly Row[], names: number) {
	const nameOf = (row: Row) => said(names ? row.slice(0, names) : row);
	const [was, now] = [byName(before, nameOf), byName(after, nameOf)];
	/** Where a row is now, or null where it is gone. Of several with one name it is the one that says the same as it did. */
	const nowAt = (row: number): number | null => {
		const mine = before[row];
		if (!mine) return null;
		const [then, there] = [was.get(nameOf(mine))!, now.get(nameOf(mine)) ?? []];
		const isSame = (rows: readonly Row[]) => (i: number) => said(rows[i]!) === said(mine);
		const same = there.filter(isSame(after));
		if (same.length) return same[Math.min(then.filter(isSame(before)).indexOf(row), same.length - 1)]!;
		return there.length < then.length ? null : there[then.indexOf(row)]!;
	};
	/**
	 * The row to choose for one that is gone: what stands in its place under a name that nobody had, or else its neighbour
	 * among the rows as they are `shown`, the one behind it first. Null where no row is left.
	 */
	const insteadOf = (row: number, shown: readonly number[]): number | null => {
		if (!after.length) return null;
		let above = row - 1;
		while (above >= 0 && nowAt(above) === null) above--;
		const inPlace = above < 0 ? 0 : nowAt(above)! + 1;
		if (inPlace < after.length && !was.has(nameOf(after[inPlace]!))) return inPlace;
		const at = shown.indexOf(row);
		const next = [...shown.slice(at + 1), ...shown.slice(0, Math.max(0, at)).reverse()].find((each) => nowAt(each) !== null);
		return next === undefined ? Math.min(row, after.length - 1) : nowAt(next);
	};
	return { nowAt, insteadOf };
}
