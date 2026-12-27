import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { docChecks } from "../src/shared/docChecks";
import { docAudit, listDocs, projectSettings, readProject, setupProject, undoSetup } from "../src/bun/project";
import { merge } from "../src/bun/settings";
import { WorkspaceFiles } from "../src/bun/workspace";

const dir = mkdtempSync(join(tmpdir(), "ssl-studio-project-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const fresh = (name: string) => {
	const root = join(dir, name);
	mkdirSync(root, { recursive: true });
	return root;
};

test("a folder without project.toml has defaults and is not configured", async () => {
	const project = await readProject(fresh("plain"));
	expect(project).toMatchObject({ configured: false, name: "plain", docs: "docs", schema: "schema", tests: "tests", code: "src", plans: "design" });
});

test("setup writes the three files once and never overwrites", async () => {
	const root = fresh("setup");
	writeFileSync(join(root, "readme.md"), "# Mine\n");
	mkdirSync(join(root, "docs"));
	mkdirSync(join(root, "Server Scripts"));
	writeFileSync(join(root, "Server Scripts", "Orders.srvscr"), "");
	// docs/ is already there and there is code already: neither gets a README or a folder.
	expect((await setupProject(root)).sort()).toEqual(
		// The schema folder starts as its catalog, as the folders of working documents have theirs.
		[".ssl-studio/project.toml", "AGENTS.md", "schema/INDEX.md", "tests/INDEX.md"].sort(),
	);
	expect(existsSync(join(root, "src"))).toBe(false);
	expect(await Bun.file(join(root, "readme.md")).text()).toBe("# Mine\n");
	expect(existsSync(join(root, "README.md"))).toBe(process.platform === "darwin" || process.platform === "win32");
	expect(await setupProject(root)).toEqual([]);
	expect(await readProject(root)).toMatchObject({ configured: true, name: "setup" });
});

test("project.toml chooses the name, docs folder, model and style", async () => {
	const root = fresh("chosen");
	mkdirSync(join(root, ".ssl-studio"));
	writeFileSync(
		join(root, ".ssl-studio", "project.toml"),
		'[project]\nname = "Orders"\ndescription = "Order entry"\n[folders]\ndocs = "notes/"\nschema = "db"\ncode = "."\n[agent]\nmodel = "ollama/qwen3:14b"\n[style]\npreset = "server"\n',
	);
	const project = await readProject(root);
	expect(project).toMatchObject({ name: "Orders", description: "Order entry", docs: "notes", schema: "db", tests: "tests", code: ".", agentModel: "ollama/qwen3:14b", stylePreset: "server" });
	// The user's setting, then the project's, then what the IDE saved for the workspace. (That is `merge`, laying
	// one over the next. For the model, SettingsStore.load puts the user's own over the project's and takes none
	// from the workspace's settings.json: test/pass3MediumsBackend.test.ts.)
	expect(merge({ agentModel: "a/user" }, projectSettings(project)).agentModel).toBe("ollama/qwen3:14b");
	expect(merge({ agentModel: "a/user" }, projectSettings(project), { agentModel: "b/workspace" }).agentModel).toBe("b/workspace");
	expect(merge({ agentModel: "a/user" }, projectSettings(await readProject(fresh("none")))).agentModel).toBe("a/user");
});

test("a docs folder outside the project, or a broken file, falls back to the defaults", async () => {
	const root = fresh("bad");
	mkdirSync(join(root, ".ssl-studio"));
	writeFileSync(join(root, ".ssl-studio", "project.toml"), '[folders]\ndocs = "../elsewhere"\n');
	expect((await readProject(root)).docs).toBe("docs");
	writeFileSync(join(root, ".ssl-studio", "project.toml"), "[project\nname = ");
	const broken = await readProject(root);
	expect(broken).toMatchObject({ configured: true, name: "bad", docs: "docs" });
	expect(broken.error).toBeTruthy();
});

test("the document list puts README and AGENTS first, missing or not, and says which are unwritten", async () => {
	const root = fresh("docs");
	mkdirSync(join(root, ".ssl-studio"));
	writeFileSync(join(root, ".ssl-studio", "project.toml"), "");
	let docs = await listDocs(new WorkspaceFiles(root), await readProject(root));
	expect(docs.map((d) => [d.name, d.exists])).toEqual([["README.md", false], ["AGENTS.md", false], ["project.toml", true]]);
	rmSync(join(root, ".ssl-studio"), { recursive: true });
	// A new folder starts as its catalog, not as a README: for the code too, where there are no scripts yet.
	expect(await setupProject(root)).toContain("src/INDEX.md");
	mkdirSync(join(root, "docs", "adr"), { recursive: true });
	writeFileSync(join(root, "schema", "ORDERS.sql"), "");
	mkdirSync(join(root, "design"));
	writeFileSync(join(root, "docs", "adr", "0001-first.md"), "# One\n");
	writeFileSync(join(root, "docs", "notes.txt"), "not listed");
	writeFileSync(join(root, "design", "Orders.plan.json"), "{}");
	writeFileSync(join(root, "AGENTS.md"), "# Agents\n\nWritten.\n");
	docs = await listDocs(new WorkspaceFiles(root), await readProject(root));
	expect(docs.map((d) => [d.group, d.name, d.exists, d.untouched])).toEqual([
		["project", "README.md", true, true],
		["project", "AGENTS.md", true, false],
		["project", "project.toml", true, undefined],
		["docs", "adr/0001-first.md", true, undefined],
		["docs", "INDEX.md", true, undefined],
		["schema", "INDEX.md", true, undefined],
		["schema", "ORDERS.sql", true, undefined],
		["plans", "Orders.plan.json", true, undefined],
		// The tests' and the code's catalogs are listed with the project's own files: those folders have no list here.
		["project", "src/INDEX.md", true, undefined],
		["project", "tests/INDEX.md", true, undefined],
	]);
	// Each catalog says whose it is, and whether it still says what its folder holds: the docs' and the schema's
	// have had a file put beside them since they were written.
	expect(docs.filter((d) => d.catalog).map((d) => [d.catalog!.area, d.catalog!.stale])).toEqual([["docs", true], ["schema", true], ["code", false], ["tests", false]]);
});

test("the preview says what setup would create and writes nothing", async () => {
	const root = fresh("preview");
	const planned = await setupProject(root, true);
	expect(planned.sort()).toEqual([".ssl-studio/project.toml", "AGENTS.md", "README.md", "docs/INDEX.md", "schema/INDEX.md", "src/INDEX.md", "tests/INDEX.md"].sort());
	expect(readdirSync(root)).toEqual([]);
	// What was previewed is what gets written.
	expect((await setupProject(root)).sort()).toEqual(planned.sort());
});

test("undoing a setup removes what it wrote, with the folders it left empty", async () => {
	const root = fresh("undo");
	writeFileSync(join(root, "Notes.txt"), "mine\n");
	await setupProject(root);
	const { removed, kept } = await undoSetup(root);
	expect(removed.length).toBe(7);
	expect(kept).toEqual([]);
	expect(readdirSync(root)).toEqual(["Notes.txt"]);
});

test("undoing a setup keeps a file that was changed since, and a folder that now holds something else", async () => {
	const root = fresh("undo-kept");
	await setupProject(root);
	writeFileSync(join(root, "README.md"), "# Written by hand\n");
	writeFileSync(join(root, "docs", "Decisions.md"), "# Decisions\n");
	const { removed, kept } = await undoSetup(root);
	expect(kept).toEqual(["README.md"]);
	expect(removed).toContain("docs/INDEX.md");
	expect(readdirSync(root).sort()).toEqual(["README.md", "docs"]);
	expect(readdirSync(join(root, "docs"))).toEqual(["Decisions.md"]);
});

test("there is nothing to undo twice, or in a folder that was never set up", async () => {
	const root = fresh("undo-once");
	await setupProject(root);
	await undoSetup(root);
	expect(await undoSetup(root)).toEqual({ removed: [], kept: [] });
	expect(await undoSetup(fresh("never"))).toEqual({ removed: [], kept: [] });
});

const holding = (name: string, files: Record<string, string>) => {
	const root = fresh(name);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(join(root, path, ".."), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
};

test("a project that is there is set up as it lies: its tests stay where they are, and only what is there is named", async () => {
	const root = holding("there", {
		"README.md": "# Billing\n\nWhat was decided is in [decisions](docs/decisions).\n",
		"src/Billing/PadCustNo.ssl": ":RETURN 1;\n",
		"src/Tests/TestPadCustNo.ssl": ":RETURN 1;\n",
		"docs/decisions/0001-pad.md": "# 1. Numbers are padded\n",
		"registry/customers.csv": "name,status\nA,done\n",
	});
	const made = await setupProject(root);
	expect(made.sort()).toEqual([".ssl-studio/project.toml", "AGENTS.md", "schema/INDEX.md"].sort());
	const project = await readProject(root);
	expect(project).toMatchObject({ code: "src", tests: "src/Tests", docs: "docs" });
	const said = await Bun.file(join(root, "AGENTS.md")).text();
	for (const folder of ["src/", "src/Tests/", "docs/", "docs/decisions/", "registry/", "schema/"]) expect(said).toContain(`- \`${folder}\`: `);
	// Each folder that has a line of its own is there; those made later are said to be.
	for (const [, folder] of said.matchAll(/^- `([^`]+)\/`: /gm)) expect([folder, existsSync(join(root, folder!))]).toEqual([folder, true]);
	expect(said).toContain("they may not be there yet:\n  - `docs/tickets/`: ");
	for (const folder of ["docs/specs/", "docs/knowledge/", "docs/registries/", "design/"]) expect(said).toContain(`\n  - \`${folder}\`: `);
	expect(existsSync(join(root, "tests"))).toBe(false);
});

test("a registry in the project's own folder is listed with the registries, and asks for no catalog", async () => {
	const root = holding("own-registry", { "registry/customers.csv": "name,status\nA,done\nB,open\n", "registry/notes.txt": "x", "docs/registry/sites.tsv": "name\nNorth\n" });
	const listed = (await listDocs(new WorkspaceFiles(root), await readProject(root))).filter((doc) => doc.group === "registries");
	expect(listed.map(({ name, outside, rows }) => [name, outside, rows])).toEqual([
		["customers.csv", "registry", 2],
		["sites.tsv", "docs/registry", 1],
	]);
	expect(docChecks(listed).filter((check) => /catalog/.test(check.text))).toEqual([]);
});

test("a link to a folder keeps what is in it from being called forgotten", async () => {
	const root = holding("folder-link", { "README.md": "# Billing\n\nSee [decisions](docs/decisions/).\n", "docs/decisions/0001-pad.md": "# 1. Numbers are padded\n", "docs/alone.md": "# Alone\n" });
	const audit = await docAudit(new WorkspaceFiles(root), await readProject(root));
	expect(audit.issues.filter((issue) => issue.kind === "orphan").map((issue) => relative(root, issue.path).split(sep).join("/"))).toEqual(["docs/alone.md"]);
});
