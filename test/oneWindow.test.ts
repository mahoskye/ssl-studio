// ADR 0072: a folder is open in one window at a time, so that no window's unsaved text takes the place of another's.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { broughtToFront, createBackend, type Host } from "../src/bun/backend";
import { OpenFolders } from "../src/bun/openFolders";
import { removeFolder } from "./removeFolder";

const base = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-studio-one-window-")));
const closing: (() => void)[] = [];
afterAll(() => {
	for (const close of closing) close();
	removeFolder(base);
});

let made = 0;
function folder(name = "lots") {
	const root = join(base, String(++made), name);
	mkdirSync(root, { recursive: true });
	writeFileSync(join(root, "A.ssl"), ":RETURN 1;\n");
	return { root, file: join(root, "A.ssl") };
}

/** A window of the app: its backend, what it was told to say, and how often it came to the front. */
function window(kind: "app" | "browser" = "app") {
	const said: string[] = [];
	const seen = { fronts: 0, kinds: [] as string[] };
	const host: Host = {
		app: "0",
		kind,
		quit() {},
		pick: async () => null,
		trash: async () => {},
		toFront: () => void seen.fronts++,
		emit: (event, payload) => {
			if (event !== "notice") return;
			said.push((payload as { text: string }).text);
			seen.kinds.push((payload as { kind: string }).kind);
		},
	};
	const backend = createBackend(host);
	closing.push(() => backend.dispose());
	return { ...backend, said, seen };
}

const texts = async (of: ReturnType<typeof window>) => (await of.api.unsavedKept()).map((each) => each.text).sort();

describe("a folder is open in one window at a time", () => {
	test("[REQ-23] the window that has it comes to the front, and its unsaved text is not written over", async () => {
		const { root, file } = folder();
		const other = folder("other");
		const one = window();
		const two = window();
		await one.api.openFolder(root);
		await one.api.unsavedKeep(root, [{ path: file, text: "an hour of work" }, { path: "untitled:Untitled-1", text: "notes" }], []);
		await two.api.openFolder(other.root);

		expect(await two.api.openFolder(root)).toBeNull();
		expect(one.seen.fronts).toBe(1);
		expect(two.said).toEqual(["lots is open in another window, which is now in front."]);
		// The one that asked stays with the folder it has, which can still be saved in and is still its own.
		expect((await two.api.workspace())?.root).toBe(other.root);
		await two.api.write(other.file, ":RETURN 2;\n");
		expect(await one.api.openFolder(other.root)).toBeNull();
		await two.api.unsavedKeep(root, [{ path: file, text: "x" }], []).catch(() => {});
		expect(await texts(one)).toEqual(["an hour of work", "notes"]);

		// Closed in the first, it opens in the second, with what was left unsaved.
		one.dispose();
		expect((await two.api.openFolder(root))?.root).toBe(root);
		expect(await texts(two)).toEqual(["an hour of work", "notes"]);
	});

	test("the same folder is opened again in its own window, and is free once another is opened there", async () => {
		const { root } = folder();
		const one = window();
		const two = window();
		await one.api.openFolder(root);
		expect((await one.api.openFolder(root))?.root).toBe(root);
		expect(await two.api.openFolder(root)).toBeNull();
		await one.api.openFolder(folder().root);
		expect((await two.api.openFolder(root))?.root).toBe(root);
		await two.api.closeWorkspace();
		expect((await one.api.openFolder(root))?.root).toBe(root);
	});

	test("[ERR-10] a folder added to read only is shared, and one to write in is not", async () => {
		const shared = folder("Common");
		const one = window();
		const two = window();
		await one.api.openFolder(folder().root);
		await two.api.openFolder(folder().root);
		await one.api.addWorkspaceFolder(shared.root, { readOnly: true });
		expect((await two.api.addWorkspaceFolder(shared.root, { readOnly: true }))?.folders?.length).toBe(2);
		await one.api.setWorkspaceFolderOptions(shared.root, { readOnly: false });
		expect((await two.api.setWorkspaceFolderOptions(shared.root, { readOnly: false })).folders?.find((each) => each.path === shared.root)?.readOnly).toBe(true);
		expect(two.said).toEqual(["Common is open in another window, which is now in front."]);
		// Nor does it become the folder that takes the documents without a file, by the first one going.
		const first = (await two.api.workspace())!.root;
		expect((await two.api.removeWorkspaceFolder(first)).root).toBe(first);
		const three = window();
		await three.api.openFolder(folder().root);
		expect(await three.api.addWorkspaceFolder(shared.root)).toBeNull();
	});

	test("the app started with a folder that is open opens no window of its own", async () => {
		const { root } = folder();
		const one = window();
		let left = 0;
		const start = (target: string | string[]) => broughtToFront(target, () => void left++);
		expect(await start(root)).toBe(false);
		await one.api.openFolder(root);
		expect(await start(root)).toBe(true);
		expect(await start([folder().root, root])).toBe(true);
		expect(await start(join(root, "not-there"))).toBe(false);
		expect([one.seen.fronts, left]).toEqual([2, 2]);
	});

	test("a window that has it and does not answer is named, and that stays on screen", async () => {
		const { root } = folder();
		const hangs = new OpenFolders();
		expect(hangs.hold([root])).toBeNull();
		const two = window();
		expect(await two.api.openFolder(root)).toBeNull();
		expect(two.said).toEqual(["lots is open in another window, which does not answer. Close that window, then open the folder here."]);
		// An error is not taken away on its own; other notices go after four seconds.
		expect(two.seen.kinds).toEqual(["error"]);
		hangs.keepOnly([]);
		expect((await two.api.openFolder(root))?.root).toBe(root);
	});

	test("the browser host keeps its unsaved text apart from the app's", async () => {
		const { root, file } = folder();
		const app = window();
		const tab = window("browser");
		await app.api.openFolder(root);
		expect((await tab.api.openFolder(root))?.root).toBe(root);
		await app.api.unsavedKeep(root, [{ path: file, text: "in the app" }], []);
		await tab.api.unsavedKeep(root, [{ path: file, text: "in the browser" }], []);
		expect([await texts(app), await texts(tab)]).toEqual([["in the app"], ["in the browser"]]);
		// Another one started on its own would write in the same place.
		const second = window("browser");
		expect(await second.api.openFolder(root)).toBeNull();
		expect(second.said).toEqual(["lots is open in another SSL Studio in the browser, started on its own. Stop that one, then open the folder here."]);
	});

	test("another program's folder is free as soon as that program ends, however it ends, and one that hangs is said to", async () => {
		const { root } = folder();
		const locks = join(base, "locks");
		// Holds the folder, and then does nothing more, as a program that hangs.
		const script = join(base, "holds.ts");
		writeFileSync(script, `import { OpenFolders } from ${JSON.stringify(join(import.meta.dir, "../src/bun/openFolders"))};\nconsole.log(String(new OpenFolders(() => {}, process.argv[2]).hold([process.argv[3]!])));\nBun.sleepSync(60_000);\n`);
		const other = Bun.spawn([process.execPath, script, locks, root], { stdout: "pipe" });
		const { value } = await other.stdout.getReader().read();
		expect(new TextDecoder().decode(value).trim()).toBe("null");
		const mine = new OpenFolders(() => {}, locks);
		expect(mine.hold([root])).toBe(root);
		expect(await mine.ask(root, 200)).toBe(false);
		other.kill("SIGKILL");
		await other.exited;
		expect(mine.hold([root])).toBeNull();
		mine.keepOnly([]);
	}, 20_000);
});
