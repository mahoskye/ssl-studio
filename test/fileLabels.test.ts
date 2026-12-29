// What the code editor calls a file in its peek of references and definitions, asked of the editor's own label service.
import { describe, expect, mock, test } from "bun:test";
import { join } from "node:path";
import { relativeInWorkspace } from "../src/shared/workspaceFile";

const vs = join(import.meta.dir, "../node_modules/monaco-editor/esm/vs");
// The services of the editor, of which only the one for labels is asked: the others want a page.
const { URI } = await import(`${vs}/base/common/uri.js`);
class OwnLabels {
	getUriLabel = (uri: any) => (uri.scheme === "file" ? uri.fsPath : uri.path);
}
mock.module("monaco-editor/editor/standalone/browser/standaloneServices", () => ({ StandaloneServices: { get: () => new OwnLabels() } }));
const { nameFilesBy } = await import("../src/view/editor/fileLabels");

const at = (...parts: string[]) => join(import.meta.dir, "gauges", ...parts);
const folder = (name: string, primary = false) => ({ path: at(name), name, primary, readOnly: false });
const named = (folders: ReturnType<typeof folder>[], path: string) => {
	const labels = new OwnLabels();
	nameFilesBy((file) => relativeInWorkspace(folders, file), labels as any);
	return labels.getUriLabel(URI.file(path));
};

describe("[REQ-04] what a peek calls a file", () => {
	test("is its path in the project, with the folder in front when several are open", () => {
		const script = at("river", "src", "Tides", "Levels.ssl");
		expect(named([folder("river", true)], script)).toBe("src/Tides/Levels.ssl");
		expect(named([folder("river", true), folder("wells")], script)).toBe("river/src/Tides/Levels.ssl");
		expect(named([folder("river", true)], at("river"))).toBe("");
		expect(named([folder("river", true), folder("wells")], at("wells"))).toBe("wells");
	});
	test("is left as it is for a text that is no file", () => {
		const labels = new OwnLabels();
		nameFilesBy(() => "a file", labels as any);
		expect(labels.getUriLabel(URI.parse("untitled:Untitled-1"))).toBe("Untitled-1");
	});
});
