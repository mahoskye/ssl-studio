// Files copied in the app are there to paste in the system's file manager, and the other way round (ADR 0021). The
// clipboard itself is asked in the self-test, in the app's own window; here it is one of the test's own.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createBackend, type Host } from "../src/bun/backend";
import { dropFiles, filesInUriList } from "../src/bun/fileClipboard";
import { pastedFromOutside } from "../src/view/panels/explorerMoves";
import { removeFolder } from "./removeFolder";

const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-studio-file-clipboard-")));
afterAll(() => removeFolder(tmp));

async function opened(name: string, clipboard: { files: string[] } | null) {
	const root = join(tmp, name, "ws");
	mkdirSync(root, { recursive: true });
	const host: Host = {
		app: "test",
		kind: "app",
		emit: () => {},
		pick: async () => null,
		trash: async () => {},
		quit: () => {},
		...(clipboard ? { files: { read: async () => clipboard.files, write: async (paths: string[]) => ((clipboard.files = paths), true) } } : {}),
	} as Host;
	const backend = createBackend(host);
	await backend.api.openFolder(root);
	return { root, outside: join(tmp, name), ...backend };
}

describe("the forms a system writes", () => {
	test("[REQ-07] Windows' list of files, as its own programs read it", () => {
		const data = dropFiles(["C:\\a b.ssl", "D:\\é.sql"]);
		expect(data.readUInt32LE(0)).toBe(20);
		expect(data.readUInt32LE(16)).toBe(1);
		expect(data.toString("utf16le", 20)).toBe("C:\\a b.ssl\0D:\\é.sql\0\0");
	});

	test("[REQ-07] a Linux file manager's list of addresses", () => {
		const [one, two] = [join(tmp, "a b.ssl"), join(tmp, "é.sql")];
		expect(filesInUriList(`copy\n${pathToFileURL(one).href}\r\nhttps://example.test/x\r\n${pathToFileURL(two).href}`)).toEqual([one, two]);
	});
});

describe("what a paste is of", () => {
	const file = (path: string) => ({ path, kind: "file" as const });
	const held = { path: "/ws/a.ssl", kind: "file" as const, cut: true, offered: ["/ws/a.ssl"] };
	test("[REQ-07] what was copied last, wherever that was", () => {
		expect(pastedFromOutside(null, [file("/x/b.ssl")])).toEqual([file("/x/b.ssl")]);
		expect(pastedFromOutside(held, [file("/x/b.ssl")])).toEqual([file("/x/b.ssl")]);
		// The app's own copy is still what the system holds: a cut stays a move, also after a rename in the tree.
		expect(pastedFromOutside(held, [file("/ws/a.ssl")])).toBeNull();
		expect(pastedFromOutside({ ...held, path: "/ws/renamed.ssl" }, [file("/ws/a.ssl")])).toBeNull();
		expect(pastedFromOutside(held, [])).toBeNull();
		expect(pastedFromOutside(held, null)).toBeNull();
		// The system did not take what was copied here, so what it holds is older.
		expect(pastedFromOutside({ ...held, offered: undefined }, [file("/x/b.ssl")])).toBeNull();
	});
});

describe("in the backend", () => {
	test("[REQ-07] files and folders are copied in, and what they are copied from is left as it is", async () => {
		const clipboard = { files: [] as string[] };
		const ws = await opened("in", clipboard);
		try {
			const pdf = join(ws.outside, "Form.pdf");
			writeFileSync(pdf, new Uint8Array([0x25, 0x50, 0, 1, 2]));
			mkdirSync(join(ws.outside, "Lab", "sub"), { recursive: true });
			writeFileSync(join(ws.outside, "Lab", "sub", "a.ssl"), "one\n");
			clipboard.files = [pdf, join(ws.outside, "Lab"), join(ws.outside, "gone.ssl")];
			expect(await ws.api.filesOnClipboard()).toEqual([{ path: pdf, kind: "file" }, { path: join(ws.outside, "Lab"), kind: "dir" }]);
			await ws.api.copyFromClipboard(pdf, join(ws.root, "Form.pdf"));
			await ws.api.copyFromClipboard(join(ws.outside, "Lab"), join(ws.root, "Lab"));
			expect([...readFileSync(join(ws.root, "Form.pdf"))]).toEqual([0x25, 0x50, 0, 1, 2]);
			expect(readFileSync(join(ws.root, "Lab", "sub", "a.ssl"), "utf8")).toBe("one\n");
			expect(existsSync(pdf)).toBe(true);
			writeFileSync(join(ws.root, "Form.pdf"), "mine");
			await expect(ws.api.copyFromClipboard(pdf, join(ws.root, "Form.pdf"))).rejects.toThrow("already exists");
			expect(readFileSync(join(ws.root, "Form.pdf"), "utf8")).toBe("mine");
		} finally {
			ws.dispose();
		}
	});

	test("[REQ-07] only what the clipboard was seen to hold is read, and never a folder the workspace is in", async () => {
		const clipboard = { files: [] as string[] };
		const ws = await opened("only", clipboard);
		try {
			const other = join(ws.outside, "private.txt");
			writeFileSync(other, "private");
			await expect(ws.api.copyFromClipboard(other, join(ws.root, "private.txt"))).rejects.toThrow("not on the clipboard");
			clipboard.files = [ws.outside];
			await ws.api.filesOnClipboard();
			await expect(ws.api.copyFromClipboard(ws.outside, join(ws.root, "all"))).rejects.toThrow("holds this workspace");
			expect(existsSync(join(ws.root, "all"))).toBe(false);
			clipboard.files = [other];
			await ws.api.filesOnClipboard();
			await expect(ws.api.copyFromClipboard(other, join(ws.outside, "elsewhere.txt"))).rejects.toThrow();
			expect(existsSync(join(ws.outside, "elsewhere.txt"))).toBe(false);
		} finally {
			ws.dispose();
		}
	});

	test("[REQ-07] a file of the workspace is put there by its path, one outside is not, and a browser has no way to it", async () => {
		const clipboard = { files: [] as string[] };
		const ws = await opened("out", clipboard);
		try {
			writeFileSync(join(ws.root, "a.ssl"), "one\n");
			expect(await ws.api.filesToClipboard([join(ws.root, "a.ssl")])).toEqual([join(ws.root, "a.ssl")]);
			await expect(ws.api.filesToClipboard([join(ws.outside, "b.ssl")])).rejects.toThrow("outside the workspace");
			expect(clipboard.files).toEqual([join(ws.root, "a.ssl")]);
		} finally {
			ws.dispose();
		}
		const browser = await opened("browser", null);
		try {
			expect(await browser.api.filesOnClipboard()).toBeNull();
			expect(await browser.api.filesToClipboard([join(browser.root, "a.ssl")])).toBeNull();
		} finally {
			browser.dispose();
		}
	});
});
