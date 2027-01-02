// Pictures on the clipboard: which there are, and what is said where there is no place for one.
import { IMAGE_FILE_RE } from "./imageResolve";

/** Extracts pasted or dropped image files from a clipboard / drag-and-drop `DataTransfer`. */
export function extractImageFiles(dt: DataTransfer | null): File[] {
	if (!dt) return [];
	const out: File[] = [];
	if (dt.items) {
		for (const item of dt.items) {
			if (item.kind === "file" && item.type.startsWith("image/")) {
				const f = item.getAsFile();
				if (f) out.push(f);
			}
		}
	}
	if (!out.length && dt.files) {
		for (const f of dt.files) {
			if (f.type.startsWith("image/") || IMAGE_FILE_RE.test(f.name)) out.push(f);
		}
	}
	return out;
}

/** The pictures of a clipboard that holds nothing else: cells and words that are copied often bring one of themselves along. */
export const onlyPictures = (dt: DataTransfer | null): File[] => (dt?.getData("text/plain") ? [] : extractImageFiles(dt));

/** Said where a picture is pasted into a file of text. */
export const noPlaceForPicture = (name: string) => `A picture cannot be put into ${name}. Paste it into a Markdown document: it is kept as a file there.`;
