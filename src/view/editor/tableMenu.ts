// What the right button offers on a cell of a table that is drawn in a document. The steps are those of the commands
// for tables, by their ids.
import type { RowMenuEntry } from "../../shared/contextMenu";
import type { MarkdownTable, TableCellRange } from "../../shared/markdownTables";
import { displayKeyForPlatform, isMacPlatform } from "../keys";

export const COPY = { tsv: "copy-tsv", csv: "copy-csv", file: "export-csv", empty: "empty" } as const;

/**
 * The entries, and the cells that a step is for: all that are marked where one of them was clicked, as with the
 * commands and in a spreadsheet, or else the one that was clicked.
 */
export function tableMenu(table: MarkdownTable, row: number, col: number, marked: TableCellRange | null, readOnly: boolean): { entries: RowMenuEntry[]; cells: TableCellRange } {
	const within = marked && row >= marked.minRow && row <= marked.maxRow && col >= marked.minCol && col <= marked.maxCol;
	const cells = within ? marked : { minRow: row, maxRow: row, minCol: col, maxCol: col };
	const [height, width] = [cells.maxRow - cells.minRow + 1, cells.maxCol - cells.minCol + 1];
	const rows = height > 1 ? `${height} rows` : "row";
	const cols = width > 1 ? `${width} columns` : "column";
	const [lastRow, lastCol] = [table.rows.length - 1, table.alignments.length - 1];
	const align = table.alignments[col] ?? "none";
	const keys = marked ? displayKeyForPlatform("ctrl+c", isMacPlatform()) : undefined;
	const what = marked ? "selection" : "table";
	const copy: RowMenuEntry[] = [
		{ label: `Copy ${what} as TSV`, value: COPY.tsv, keys },
		{ label: `Copy ${what} as CSV`, value: COPY.csv },
	];
	const toFile: RowMenuEntry = { label: "Export .csv…", value: COPY.file };
	if (readOnly) return { entries: [...copy, "separator", toFile], cells };
	return {
		cells,
		entries: [
			{ label: "Insert row above", value: "md-table-row-above" },
			{ label: "Insert row below", value: "md-table-row-below" },
			{ label: "Insert column left", value: "md-table-col-left" },
			{ label: "Insert column right", value: "md-table-col-right" },
			"separator",
			{
				label: "Move",
				children: [
					{ label: `Move ${rows} up`, value: "md-table-row-up", disabled: cells.minRow <= 1 },
					{ label: `Move ${rows} down`, value: "md-table-row-down", disabled: cells.minRow <= 0 || cells.maxRow >= lastRow },
					"separator",
					{ label: `Move ${cols} left`, value: "md-table-col-move-left", disabled: cells.minCol <= 0 },
					{ label: `Move ${cols} right`, value: "md-table-col-move-right", disabled: cells.maxCol >= lastCol },
				],
			},
			{
				label: `Align ${cols}`,
				children: [
					{ label: "Align left", value: "md-table-align-left", checked: align === "left" },
					{ label: "Align center", value: "md-table-align-center", checked: align === "center" },
					{ label: "Align right", value: "md-table-align-right", checked: align === "right" },
				],
			},
			{
				label: "Sort column",
				children: [
					{ label: "Sort ascending (A–Z)", value: "md-table-sort-asc" },
					{ label: "Sort descending (Z–A)", value: "md-table-sort-desc" },
				],
			},
			"separator",
			{ label: `Delete ${rows}`, value: "md-table-row-del", danger: true, disabled: cells.minRow <= 0 },
			{ label: `Delete ${cols}`, value: "md-table-col-del", danger: true, disabled: width > lastCol },
			"separator",
			...(marked ? [{ label: "Clear selected cells", value: COPY.empty, keys: "Delete" }] : []),
			...copy,
			toFile,
		],
	};
}
