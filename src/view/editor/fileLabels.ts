// What the code editor calls a file where it writes of one: the peek of references and of definitions, in its head and
// in its list, and what a problem refers to. It asks its label service, and that one on its own knows of no project: it
// answers with the path from the root of the disk.
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { ILabelService } from "monaco-editor/platform/label/common/label";
import type { monaco } from "./monaco";

type Labels = { getUriLabel(uri: monaco.Uri, options?: unknown): string };

/** Has the editor name each file on the disk by `name`, which is given its path. */
export function nameFilesBy(name: (path: string) => string, labels: Labels = StandaloneServices.get(ILabelService)) {
	const others = labels.getUriLabel.bind(labels);
	labels.getUriLabel = (uri, options) => (uri.scheme === "file" ? name(uri.fsPath) : others(uri, options));
}
