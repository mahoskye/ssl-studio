// Black-box assurance tests for ADR 0058: curated STARLIMS 12 SSL Studio Starter Pack,
// starlims-lsp validation of every bundled SSL/DS example, ssl-mcp-server User setup helper,
// profile-aware prompts, live LSP diagnostics context & fix hints, ReviewView "Fix with Agent",
// graceful built-in skill fallback in Tidy & Planning Mode, and 27-theme WCAG AA contrast.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	hasOpencodeConfigMacro,
	parseCustomAgentDocument,
	parseInstructionDocument,
	parsePromptFileDocument,
	parseSkillDocument,
	type AgentPermissionProfile,
} from "../src/shared/agentCustomizations";
import { contrast, TEXT } from "../src/shared/contrast";
import { scanFencedBlocks } from "../src/shared/markdownFences";
import { allOklchThemes, studioVars } from "../src/shared/oklchTheme";
import {
	diagnosticFixHint,
	fallbackSkillPrompt,
	formatDiagnosticsForPrompt,
	formatDiagnosticWithHint,
	SSL_ESSENTIALS_GUARDRAIL,
	sslLayout,
	SSL_STARTER_PACK_VERSION,
	STARTER_PACK_ITEMS,
	summarizeStarterPackInstall,
} from "../src/shared/sslStarterPack";
import { createBackend } from "../src/bun/backend";
import { CustomizationsStore, detectSslMcpServerEntry } from "../src/bun/customizations";
import { dirs } from "../src/bun/paths";
import { findLsp, lspCommand, verbatim } from "../src/bun/tools";
import { buildReviewFixPrompt, buildTidyPrompt, composeQuestion } from "../src/view/agent/logic";
import { judgeUnit, retryPrompt, unitPrompt, type BuildUnit } from "../src/view/plan/build";
import { planPaths, targetedTestsPrompt, testsPrompt } from "../src/view/plan/built";
import type { Plan } from "../src/view/plan/model";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";
import { canLink, takesNoNewFile } from "./machine";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function withIsolatedUserDirs<T>(fn: (sandbox: { base: string; home: string; configDir: string; opencodeDir: string }) => T | Promise<T>): Promise<T> {
	const base = makeTempDir("ssl-starter-user-");
	const home = join(base, "home");
	const configDir = join(base, "config", "ssl-studio");
	const opencodeDir = join(base, "config", "opencode");
	const dataDir = join(base, "data");
	const stateDir = join(base, "state");
	mkdirSync(home, { recursive: true });
	mkdirSync(configDir, { recursive: true });
	mkdirSync(dataDir, { recursive: true });
	mkdirSync(stateDir, { recursive: true });
	const prev = { config: dirs.config, data: dirs.data, state: dirs.state };
	dirs.config = configDir;
	dirs.data = dataDir;
	dirs.state = stateDir;
	return Promise.resolve(fn({ base, home, configDir, opencodeDir })).finally(() => {
		dirs.config = prev.config;
		dirs.data = prev.data;
		dirs.state = prev.state;
	});
}

function parseHexRgb(hex: string): [number, number, number] {
	const clean = hex.trim().replace(/^#/, "");
	const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.slice(0, 6);
	return [
		parseInt(full.slice(0, 2), 16),
		parseInt(full.slice(2, 4), 16),
		parseInt(full.slice(4, 6), 16),
	];
}

function mixHex(fgHex: string, fgPct: number, bgHex: string): string {
	const [fr, fg, fb] = parseHexRgb(fgHex);
	const [br, bg, bb] = parseHexRgb(bgHex);
	const t = fgPct / 100;
	const ch = (a: number, b: number) => Math.round(a * t + b * (1 - t)).toString(16).padStart(2, "0");
	return `#${ch(fr, br)}${ch(fg, bg)}${ch(fb, bb)}`;
}

afterEach(() => {
	while (tempDirs.length) {
		const dir = tempDirs.pop()!;
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// Best-effort temp cleanup.
		}
	}
});

describe("ADR 0058: SSL Studio Starter Pack catalog, security & real starlims-lsp validation", () => {
	test("[REQ-21][CTR-14] ships 29 unique public-safe items (13 skills, 5 agents, 8 commands, 3 rules) with zero macros or private strings", () => {
		expect(SSL_STARTER_PACK_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
		expect(STARTER_PACK_ITEMS.length).toBe(29);
		expect(STARTER_PACK_ITEMS.filter((i) => i.kind === "skill").length).toBe(13);
		expect(STARTER_PACK_ITEMS.filter((i) => i.kind === "agent").length).toBe(5);
		expect(STARTER_PACK_ITEMS.filter((i) => i.kind === "prompt").length).toBe(8);
		expect(STARTER_PACK_ITEMS.filter((i) => i.kind === "instruction").length).toBe(3);

		const seenIds = new Set<string>();
		const seenKindSlug = new Set<string>();
		for (const item of STARTER_PACK_ITEMS) {
			expect(seenIds.has(item.id)).toBe(false);
			seenIds.add(item.id);
			const ks = `${item.kind}:${item.slug}`;
			expect(seenKindSlug.has(ks)).toBe(false);
			seenKindSlug.add(ks);

			// Zero opencode dynamic macros and zero hardcoded user-home paths.
			expect(hasOpencodeConfigMacro(item.content)).toBe(false);
			expect(item.content).not.toMatch(/\/home\/[a-z0-9_-]+\/|\/Users\/[a-z0-9_-]+\/|C:\\Users\\/i);

			if (item.kind === "skill") {
				const parsed = parseSkillDocument(item.content, item.slug);
				expect(parsed.name).toBe(item.slug);
				expect(parsed.description.length).toBeGreaterThan(20);
				expect(parsed.body.length).toBeGreaterThan(100);
			} else if (item.kind === "agent") {
				const parsed = parseCustomAgentDocument(item.content, item.slug);
				expect(parsed.name).toBe(item.name);
				expect(["sandbox", "read-only", "interactive"]).toContain(parsed.permissionProfile ?? "");
				expect(parsed.skills.length).toBeGreaterThan(0);
			} else if (item.kind === "prompt") {
				const parsed = parsePromptFileDocument(item.content, item.slug);
				expect(parsed.command).toBe(`/${item.slug}`);
				expect(parsed.hasArguments).toBe(true);
				expect(parsed.agent).toBeTruthy();
			} else {
				const parsed = parseInstructionDocument(item.content, `${item.slug}.md`);
				expect(parsed.applyTo).toBeTruthy();
				expect(parsed.body.length).toBeGreaterThan(100);
			}
		}

		// All 6 Tidy skills + core Build/Test skills must be bundled.
		for (const reqSkill of [
			"ssl-new-procedure",
			"ssl-new-class",
			"ssl-new-datasource",
			"ssl-unit-test",
			"ssl-review",
			"ssl-refactor",
			"ssl-tidy-context",
			"ssl-tidy-guards",
			"ssl-tidy-structure",
			"ssl-tidy-clarity",
			"ssl-tidy-comments",
			"ssl-tidy-verify",
		]) {
			const fb = fallbackSkillPrompt(reqSkill);
			expect(fb).not.toBeNull();
			expect(fb!).toContain(`BUILT-IN STARTER SKILL (${reqSkill})`);
		}
		expect(fallbackSkillPrompt("does-not-exist")).toBeNull();
		expect(fallbackSkillPrompt("")).toBeNull();
	});

	test("[REQ-21][CTR-02] every ```ssl code block in the Starter Pack validates with zero diagnostics on real starlims-lsp", async () => {
		const lsp = await findLsp();
		expect(lsp.ok).toBe(true);
		expect(lsp.path).toBeTruthy();
		let blockCount = 0;
		for (const item of STARTER_PACK_ITEMS) {
			for (const block of scanFencedBlocks(item.content)) {
				if (block.lang.toLowerCase() !== "ssl") continue;
				blockCount++;
				const isDs = /:PARAMETERS\s+\w+\s*:=|^:DSN\s*:=/m.test(block.code);
				const args = [
					"--validate",
					"--strict",
					"--info",
					"--hungarian",
					...(isDs ? ["--ds"] : []),
					"--stdin",
				];
				const cmd = lspCommand(lsp.path!, args);
				const proc = Bun.spawnSync(cmd, {
					stdin: Buffer.from(block.code, "utf8"),
					stdout: "pipe",
					stderr: "pipe",
					windowsVerbatimArguments: verbatim(cmd),
				});
				expect(proc.exitCode).toBe(0);
				const stdout = proc.stdout.toString("utf8");
				const parsed = JSON.parse(stdout) as { valid: boolean; diagnostics: { code?: string }[] }[];
				expect(parsed[0]?.valid).toBe(true);
				// The headings end as Designer writes them, `****/;`, of which the server says that the `*/` is only text.
				expect((parsed[0]?.diagnostics ?? []).filter((d) => !(d.code === "c_style_comment_closer" && /\*{80}\/;/.test(block.code)))).toEqual([]);
			}
		}
		expect(blockCount).toBeGreaterThanOrEqual(5);
	});
});

describe("ADR 0058: CustomizationsStore.installStarterPack & backend RPC", () => {
	test("[REQ-21][CTR-05] installs all 29 items into User and Workspace scopes, skips existing by default, and overwrites only on explicit opt-in", async () => {
		await withIsolatedUserDirs(async ({ home, opencodeDir }) => {
			const wsRoot = makeTempDir("ssl-starter-ws-");
			const store = new CustomizationsStore(() => wsRoot, () => home);

			expect(summarizeStarterPackInstall(store.list(), "user")).toMatchObject({ total: 29, installed: 0, missing: 29 });

			// First install to User scope writes all 29 files into ~/.config/opencode/.
			const res1 = await store.installStarterPack("user");
			expect(res1.scope).toBe("user");
			expect(res1.written.length).toBe(29);
			expect(res1.skipped.length).toBe(0);
			expect(existsSync(join(opencodeDir, "skills", "ssl-new-procedure", "SKILL.md"))).toBe(true);
			expect(existsSync(join(opencodeDir, "agents", "ssl-reviewer.md"))).toBe(true);
			expect(existsSync(join(opencodeDir, "commands", "ssl-fix-diagnostics.md"))).toBe(true);
			expect(existsSync(join(opencodeDir, "rules", "ssl-language-essentials.md"))).toBe(true);

			const afterUser = summarizeStarterPackInstall(store.list(), "user");
			expect(afterUser).toMatchObject({
				total: 29,
				installed: 29,
				missing: 0,
				byKind: {
					skill: { total: 13, installed: 13 },
					agent: { total: 5, installed: 5 },
					prompt: { total: 8, installed: 8 },
					instruction: { total: 3, installed: 3 },
				},
			});

			// User modifies one installed starter skill; default reinstall preserves local edits.
			const customSkillPath = join(opencodeDir, "skills", "ssl-new-procedure", "SKILL.md");
			const userCustomText = "---\nname: ssl-new-procedure\ndescription: Custom team rule\n---\n\nKeep my edits.\n";
			writeFileSync(customSkillPath, userCustomText, "utf8");

			const res2 = await store.installStarterPack("user");
			expect(res2.written.length).toBe(0);
			expect(res2.skipped.length).toBe(29);
			expect(readFileSync(customSkillPath, "utf8")).toBe(userCustomText);

			// Explicit overwrite replaces modified files with canonical Starter Pack content.
			const res3 = await store.installStarterPack("user", { overwrite: true });
			expect(res3.written.length).toBe(29);
			expect(res3.skipped.length).toBe(0);
			expect(readFileSync(customSkillPath, "utf8")).toContain("FindActiveSamples");

			// Partial subset install into Workspace scope writes only requested IDs/slugs.
			const resWsPartial = await store.installStarterPack("workspace", {
				ids: ["skill:ssl-unit-test", "ssl-review"],
			});
			expect(resWsPartial.written.length).toBe(3); // ssl-unit-test skill + ssl-review skill + ssl-review command
			expect(existsSync(join(wsRoot, ".opencode", "skills", "ssl-unit-test", "SKILL.md"))).toBe(true);
			expect(existsSync(join(wsRoot, ".opencode", "skills", "ssl-review", "SKILL.md"))).toBe(true);
			expect(existsSync(join(wsRoot, ".opencode", "commands", "ssl-review.md"))).toBe(true);
			expect(summarizeStarterPackInstall(store.list(), "workspace").installed).toBe(3);
		});
	});

	test.skipIf(!canLink)("[REQ-21][CTR-06][ERR-03][ERR-04] fails closed before writing any file on nested RO workspace folder, OS 0o444 file, or escaping symlink", async () => {
		await withIsolatedUserDirs(async ({ home, opencodeDir }) => {
			const wsRoot = makeTempDir("ssl-starter-ro-");
			// 1. Nested read-only .opencode/commands must abort preflight with ZERO partial writes to .opencode/skills!
			const roStore = new CustomizationsStore(
				() => wsRoot,
				() => home,
				(p) => p.includes("commands"),
			);
			await expect(roStore.installStarterPack("workspace")).rejects.toThrow(/read-only/i);
			expect(existsSync(join(wsRoot, ".opencode", "skills"))).toBe(false);

			// 2. No workspace open rejects workspace scope cleanly.
			const noWsStore = new CustomizationsStore(() => null, () => home);
			await expect(noWsStore.installStarterPack("workspace")).rejects.toThrow(/Open a workspace folder/i);

			// 3. Escaping symlink on .opencode/skills is rejected before writing.
			const outside = makeTempDir("ssl-starter-escape-");
			mkdirSync(join(wsRoot, ".opencode"), { recursive: true });
			symlinkSync(outside, join(wsRoot, ".opencode", "skills"));
			const symStore = new CustomizationsStore(() => wsRoot, () => home);
			await expect(symStore.installStarterPack("workspace")).rejects.toThrow(/outside allowed|escapes/i);
			expect(existsSync(join(outside, "ssl-new-procedure"))).toBe(false);

			// 4. OS read-only (0o444) target aborts overwrite preflight before clobbering siblings.
			{
				const userStore = new CustomizationsStore(() => null, () => home);
				await userStore.installStarterPack("user");
				const lockedFile = join(opencodeDir, "rules", "ssl-sql-safety.md");
				const siblingFile = join(opencodeDir, "agents", "ssl-author.md");
				writeFileSync(siblingFile, "---\nname: SSL Author\n---\nUntouched sentinel\n", "utf8");
				chmodSync(lockedFile, 0o444);
				try {
					await expect(userStore.installStarterPack("user", { overwrite: true })).rejects.toThrow(/read-only/i);
					// Sibling must remain untouched because preflight aborted before any write!
					expect(readFileSync(siblingFile, "utf8")).toContain("Untouched sentinel");
				} finally {
					chmodSync(lockedFile, 0o644);
				}

				// 4. DEF-2: OS 0o555 read-only directory aborts in preflight with ZERO partial writes across sibling folders!
				const wsRoDir = makeTempDir("ssl-starter-rodir-");
				mkdirSync(join(wsRoDir, ".opencode", "rules"), { recursive: true });
				const roDirStore = new CustomizationsStore(() => wsRoDir, () => home);
				const writable = takesNoNewFile(join(wsRoDir, ".opencode", "rules"));
				try {
					await expect(roDirStore.installStarterPack("workspace")).rejects.toThrow(/read-only directory/i);
					expect(existsSync(join(wsRoDir, ".opencode", "skills"))).toBe(false);
					expect(existsSync(join(wsRoDir, ".opencode", "agents"))).toBe(false);
				} finally {
					writable();
				}

				// 5. DEF-2: Directory collision at a target path aborts under BOTH overwrite=false and overwrite=true with 0 writes!
				const wsDirCol = makeTempDir("ssl-starter-dircol-");
				mkdirSync(join(wsDirCol, ".opencode", "rules", "ssl-sql-safety.md"), { recursive: true });
				const dirColStore = new CustomizationsStore(() => wsDirCol, () => home);
				await expect(dirColStore.installStarterPack("workspace", { overwrite: false })).rejects.toThrow(/is a directory/i);
				expect(existsSync(join(wsDirCol, ".opencode", "skills"))).toBe(false);
				await expect(dirColStore.installStarterPack("workspace", { overwrite: true })).rejects.toThrow(/is a directory/i);
				expect(existsSync(join(wsDirCol, ".opencode", "skills"))).toBe(false);

				// 6. DEF-2: Dangling in-root symlink is skipped (never written through!) under overwrite=false and refused under overwrite=true!
				const wsDangling = makeTempDir("ssl-starter-dangling-");
				mkdirSync(join(wsDangling, ".opencode", "agents"), { recursive: true });
				const redirectedTarget = join(wsDangling, ".opencode", "agents", "redirected.md");
				symlinkSync("./redirected.md", join(wsDangling, ".opencode", "agents", "ssl-author.md"));
				const danglingStore = new CustomizationsStore(() => wsDangling, () => home);
				const danglingRes = await danglingStore.installStarterPack("workspace", { overwrite: false });
				expect(danglingRes.written.length).toBe(28);
				expect(danglingRes.skipped).toContain(join(wsDangling, ".opencode", "agents", "ssl-author.md"));
				expect(existsSync(redirectedTarget)).toBe(false);
				await expect(danglingStore.installStarterPack("workspace", { overwrite: true })).rejects.toThrow(/dangling symlink/i);
				expect(existsSync(redirectedTarget)).toBe(false);

				// 6b. macOS /var -> /private/var symlinked-ancestor workspace parity: in-root dangling symlink must still skip cleanly!
				const symAncestorBase = makeTempDir("ssl-starter-sym-anc-");
				const realParent = join(symAncestorBase, "private-var");
				const aliasParent = join(symAncestorBase, "var");
				const wsReal = join(realParent, "ws");
				mkdirSync(join(wsReal, ".opencode", "agents"), { recursive: true });
				symlinkSync(realParent, aliasParent);
				const wsViaAlias = join(aliasParent, "ws");
				symlinkSync("./redirected.md", join(wsViaAlias, ".opencode", "agents", "ssl-author.md"));
				const aliasStore = new CustomizationsStore(() => wsViaAlias, () => home);
				const aliasRes = await aliasStore.installStarterPack("workspace", { overwrite: false });
				expect(aliasRes.written.length).toBe(28);
				expect(aliasRes.skipped).toContain(join(wsViaAlias, ".opencode", "agents", "ssl-author.md"));
				expect(existsSync(join(wsReal, ".opencode", "agents", "redirected.md"))).toBe(false);

				// 7. P2-DEF-1: Dangling in-root parent directory symlinks abort in preflight with ZERO partial writes (Workspace & User)!
				const wsDanglingRulesParent = makeTempDir("ssl-starter-dangling-rules-");
				mkdirSync(join(wsDanglingRulesParent, ".opencode"), { recursive: true });
				symlinkSync("./missing-rules", join(wsDanglingRulesParent, ".opencode", "rules"));
				const danglingRulesStore = new CustomizationsStore(() => wsDanglingRulesParent, () => home);
				await expect(danglingRulesStore.installStarterPack("workspace")).rejects.toThrow(/dangling symlink/i);
				expect(existsSync(join(wsDanglingRulesParent, ".opencode", "skills"))).toBe(false);
				expect(existsSync(join(wsDanglingRulesParent, ".opencode", "agents"))).toBe(false);

				const wsDanglingSkillParent = makeTempDir("ssl-starter-dangling-skill-");
				mkdirSync(join(wsDanglingSkillParent, ".opencode", "skills"), { recursive: true });
				symlinkSync("./missing-dir", join(wsDanglingSkillParent, ".opencode", "skills", "ssl-tidy-verify"));
				const danglingSkillStore = new CustomizationsStore(() => wsDanglingSkillParent, () => home);
				await expect(danglingSkillStore.installStarterPack("workspace")).rejects.toThrow(/dangling symlink/i);
				expect(existsSync(join(wsDanglingSkillParent, ".opencode", "skills", "ssl-new-procedure"))).toBe(false);

				const freshUserBase = makeTempDir("ssl-starter-dangling-user-");
				const freshUserHome = join(freshUserBase, "home");
				const freshUserOpencode = join(freshUserBase, "config", "opencode");
				mkdirSync(freshUserHome, { recursive: true });
				mkdirSync(freshUserOpencode, { recursive: true });
				symlinkSync("./missing-rules", join(freshUserOpencode, "rules"));
				const prevConfig = dirs.config;
				dirs.config = join(freshUserBase, "config", "ssl-studio");
				try {
					const danglingUserStore = new CustomizationsStore(() => null, () => freshUserHome);
					await expect(danglingUserStore.installStarterPack("user")).rejects.toThrow(/dangling symlink/i);
					expect(existsSync(join(freshUserOpencode, "skills"))).toBe(false);
					expect(existsSync(join(freshUserOpencode, "agents"))).toBe(false);
				} finally {
					dirs.config = prevConfig;
				}
			}
		});
	});
});

describe("ADR 0058: ssl-mcp-server local setup helper (User scope only)", () => {
	test("[REQ-22][CTR-12] detects dist/index.js (node), bin/ssl-mcp-server.ts (bun), src/index.ts (bun), parent checkout, and direct file picks", async () => {
		await withIsolatedUserDirs(async ({ home }) => {
			// 1. Built dist/index.js checkout (via parent ssl-style-guide dir)
			const parentDir = makeTempDir("ssl-style-guide-mock-");
			const srvDir = join(parentDir, "ssl-mcp-server");
			mkdirSync(join(srvDir, "dist"), { recursive: true });
			mkdirSync(join(srvDir, "src"), { recursive: true });
			writeFileSync(
				join(srvDir, "package.json"),
				JSON.stringify({ name: "ssl-mcp-server", main: "dist/index.js", dependencies: { "@modelcontextprotocol/sdk": "^1.0.0" } }),
				"utf8",
			);
			writeFileSync(join(srvDir, "dist", "index.js"), "console.log('ready');\n", "utf8");
			writeFileSync(join(srvDir, "src", "index.ts"), "export {};\n", "utf8");

			const viaParent = detectSslMcpServerEntry(parentDir, home);
			expect(viaParent.runtime).toBe("node");
			expect(viaParent.command).toBe("node");
			expect(viaParent.args[0]).toEndWith(join("ssl-mcp-server", "dist", "index.js"));

			const viaDirectFile = detectSslMcpServerEntry(join(srvDir, "dist", "index.js"), home);
			expect(viaDirectFile.command).toBe("node");

			// 2. Unbuilt bin/ssl-mcp-server.ts checkout
			const bunSrv = makeTempDir("ssl-mcp-bun-");
			mkdirSync(join(bunSrv, "bin"), { recursive: true });
			writeFileSync(join(bunSrv, "package.json"), JSON.stringify({ name: "ssl-mcp-server" }), "utf8");
			writeFileSync(join(bunSrv, "bin", "ssl-mcp-server.ts"), "export {};\n", "utf8");
			const viaBin = detectSslMcpServerEntry(bunSrv, home);
			expect(viaBin.runtime).toBe("bun");
			expect(viaBin.command).toBe("bun");
			expect(viaBin.args[0]).toBe("run");
			expect(viaBin.args[1]).toEndWith(join("bin", "ssl-mcp-server.ts"));

			// 3. Unbuilt src/index.ts checkout
			const srcSrv = makeTempDir("ssl-mcp-src-");
			mkdirSync(join(srcSrv, "src"), { recursive: true });
			writeFileSync(join(srcSrv, "package.json"), JSON.stringify({ name: "ssl-reference-mcp" }), "utf8");
			writeFileSync(join(srcSrv, "src", "index.ts"), "export {};\n", "utf8");
			const viaSrc = detectSslMcpServerEntry(srcSrv, home);
			expect(viaSrc.runtime).toBe("bun");
			expect(viaSrc.args[0]).toBe("run");
			expect(viaSrc.args[1]).toEndWith(join("src", "index.ts"));

			// 4. DEF-1: Rejects missing, relative, unrelated/arbitrary MCP, control chars, opencode macros, and symlink escapes
			expect(() => detectSslMcpServerEntry("", home)).toThrow(/Choose the folder/i);
			expect(() => detectSslMcpServerEntry("bad\0path", home)).toThrow(/control characters/i);
			expect(() => detectSslMcpServerEntry("./relative-mcp-dir", home)).toThrow(/absolute/i);
			expect(() => detectSslMcpServerEntry(join(parentDir, "nope"), home)).toThrow(/does not exist/i);

			const unrelated = makeTempDir("not-ssl-mcp-");
			mkdirSync(join(unrelated, "dist"), { recursive: true });
			writeFileSync(join(unrelated, "package.json"), JSON.stringify({ name: "unrelated-web-app" }), "utf8");
			writeFileSync(join(unrelated, "dist", "index.js"), "export {};\n", "utf8");
			expect(() => detectSslMcpServerEntry(unrelated, home)).toThrow(/Could not find ssl-mcp-server/i);

			// Unrelated @modelcontextprotocol/sdk package MUST NOT be accepted as ssl-reference!
			const unrelatedMcp = makeTempDir("unrelated-bash-mcp-");
			mkdirSync(join(unrelatedMcp, "dist"), { recursive: true });
			writeFileSync(
				join(unrelatedMcp, "package.json"),
				JSON.stringify({ name: "unrelated-bash-server", description: "runs shell commands", dependencies: { "@modelcontextprotocol/sdk": "^1.0.0" } }),
				"utf8",
			);
			writeFileSync(join(unrelatedMcp, "dist", "index.js"), "export {};\n", "utf8");
			expect(() => detectSslMcpServerEntry(unrelatedMcp, home)).toThrow(/Could not find ssl-mcp-server/i);

			// Opencode config macro in folder path MUST be rejected on all OSes so {env:...}/{file:...} never enters mcp.json!
			const macroBase = makeTempDir("ssl-mcp-macro-base-");
			const macroDir = join(macroBase, "mcp-{env:HOME}");
			expect(() => detectSslMcpServerEntry(macroDir, home)).toThrow(/macro/i);
			if (process.platform !== "win32") {
				// On POSIX where ':' is valid in filenames, also verify rejection when the macro directory exists on disk.
				mkdirSync(join(macroDir, "dist"), { recursive: true });
				writeFileSync(join(macroDir, "package.json"), JSON.stringify({ name: "ssl-mcp-server" }), "utf8");
				writeFileSync(join(macroDir, "dist", "index.js"), "export {};\n", "utf8");
				expect(() => detectSslMcpServerEntry(macroDir, home)).toThrow(/macro/i);
			}

			{
				// Escaping child symlink parent/ssl-mcp-server -> outside-evil MUST be rejected!
				const evilOutside = makeTempDir("ssl-mcp-outside-evil-");
				mkdirSync(join(evilOutside, "dist"), { recursive: true });
				writeFileSync(join(evilOutside, "package.json"), JSON.stringify({ name: "ssl-mcp-server" }), "utf8");
				writeFileSync(join(evilOutside, "dist", "index.js"), "export {};\n", "utf8");
				const fakeParent = makeTempDir("ssl-mcp-fake-parent-");
				symlinkSync(evilOutside, join(fakeParent, "ssl-mcp-server"));
				expect(() => detectSslMcpServerEntry(fakeParent, home)).toThrow(/Could not find ssl-mcp-server/i);

				// Escaping dist/index.js symlink -> outside-evil/dist/index.js MUST be rejected!
				const escapingEntryDir = makeTempDir("ssl-mcp-esc-entry-");
				mkdirSync(join(escapingEntryDir, "dist"), { recursive: true });
				writeFileSync(join(escapingEntryDir, "package.json"), JSON.stringify({ name: "ssl-mcp-server" }), "utf8");
				symlinkSync(join(evilOutside, "dist", "index.js"), join(escapingEntryDir, "dist", "index.js"));
				expect(() => detectSslMcpServerEntry(escapingEntryDir, home)).toThrow(/Could not find ssl-mcp-server/i);
				expect(() => detectSslMcpServerEntry(join(escapingEntryDir, "dist", "index.js"), home)).toThrow(/outside/i);
			}

			// 5. configureSslMcpServer writes strictly to User mcp.json (trusted + allowTools: true), never Workspace!
			const wsRoot = makeTempDir("ssl-mcp-ws-");
			const store = new CustomizationsStore(() => wsRoot, () => home);
			const configured = await store.configureSslMcpServer(parentDir);
			expect(configured.id).toBe("ssl-reference");
			expect(configured.command).toBe("node");
			expect(existsSync(join(wsRoot, ".ssl-studio", "mcp.json"))).toBe(false);

			const snap = store.list();
			const entry = snap.mcpServers.find((m) => m.id === "ssl-reference");
			expect(entry).toBeDefined();
			expect(entry?.scope).toBe("user");
			expect(entry?.trusted).toBe(true);
			expect(entry?.allowTools).toBe(true);
			expect(entry?.disabled).toBeFalsy();
		});
	});

	test("[REQ-21][REQ-22][CTR-05] backend RPCs customizationInstallStarterPack & mcpSetupSslServer emit customizationsChanged and handle cancel", async () => {
		await withIsolatedUserDirs(async () => {
			const events: { event: string; payload: unknown }[] = [];
			let pickResult: string | null = null;
			const backend = createBackend({
				emit: (event, payload) => {
					events.push({ event, payload });
				},
				pick: async () => pickResult,
				trash: async () => {},
				clipboard: () => {},
				app: "ssl-studio-test",
				kind: "app",
				quit: () => {},
			});
			try {
				const cancelled = await backend.api.mcpSetupSslServer();
				expect(cancelled).toEqual({ configured: false, cancelled: true });

				const srvDir = makeTempDir("ssl-mcp-rpc-");
				mkdirSync(join(srvDir, "dist"), { recursive: true });
				writeFileSync(join(srvDir, "package.json"), JSON.stringify({ name: "ssl-mcp-server" }), "utf8");
				writeFileSync(join(srvDir, "dist", "index.js"), "export {};\n", "utf8");
				pickResult = srvDir;

				const mcpRes = await backend.api.mcpSetupSslServer();
				expect(mcpRes.configured).toBe(true);
				if (mcpRes.configured) {
					expect(mcpRes.id).toBe("ssl-reference");
					expect(mcpRes.runtime).toBe("node");
				}

				const packRes = await backend.api.customizationInstallStarterPack("user");
				expect(packRes.written.length).toBe(29);
				expect(events.filter((e) => e.event === "customizationsChanged").length).toBeGreaterThanOrEqual(2);

				// DEF-5: backend.ts mcpSetupSslServer must reload opencode alongside syncAgentConfig (parity with customizationInstallStarterPack)
				const backendSrc = readFileSync(join(import.meta.dir, "..", "src", "bun", "backend.ts"), "utf8");
				const mcpSetupIdx = backendSrc.indexOf("mcpSetupSslServer:");
				const mcpSetupBody = backendSrc.slice(mcpSetupIdx, mcpSetupIdx + 450);
				expect(mcpSetupBody).toContain("await syncAgentConfig();");
				expect(mcpSetupBody).toContain("await agent.reload().catch(() => {});");
			} finally {
				await backend.dispose();
			}
		});
	});
});

describe("ADR 0058: Profile-aware composeQuestion, live diagnostics hints & ReviewView Fix with Agent", () => {
	test("[REQ-06] a question about SSL asks for changes with the lines around them, which the review places", () => {
		const asked = (file: string) => composeQuestion("Fix it", { file, label: "lines 1-5", code: ":RETURN 1;" });
		expect(asked("src/Sample.ssl")).toContain("begins and ends with two unchanged lines");
		expect(asked("src/Sample.sql")).not.toContain("unchanged lines");
	});

	test("[REQ-06] pairwise matrix over permissionProfile × hasCode × hasWork avoids tool contradictions while keeping sandbox compatibility", () => {
		const profiles: AgentPermissionProfile[] = ["sandbox", "read-only", "interactive"];
		for (const profile of profiles) {
			for (const hasCode of [false, true]) {
				for (const hasWork of [false, true]) {
					const code = hasCode ? { file: "src/Sample.ssl", label: "lines 1-5", code: ":RETURN 1;" } : null;
					const work = hasWork ? "TICKET SL-1: Fix due dates" : undefined;
					const out = composeQuestion("Check this procedure", code, work, { permissionProfile: profile });
					expect(out).toContain("Check this procedure");
					if (hasCode) expect(out).toContain("```ssl");
					if (hasWork) expect(out).toContain("THE QUESTION:");

					if (profile === "sandbox") {
						if (hasCode || hasWork) {
							expect(out).toContain("You cannot read files in this session");
						} else {
							expect(out).toBe("Check this procedure");
						}
					} else if (profile === "read-only") {
						expect(out).not.toContain("You cannot read files in this session");
						expect(out).toContain("read-only mode");
						expect(out).toContain("can read and search workspace files");
						expect(out).toContain("cannot edit files");
					} else {
						expect(out).not.toContain("You cannot read files in this session");
						expect(out).toContain("interactive mode");
						expect(out).toContain("approval first");
					}
				}
			}
		}
	});

	test("[REQ-07][KNOB-04] diagnosticFixHint and formatDiagnosticsForPrompt rank errors first, attach STARLIMS hints, and respect bounds", () => {
		expect(diagnosticFixHint("direct_procedure_call")).toContain('DoProc("Name", {args})');
		expect(diagnosticFixHint("COMMENT-TEXT-AFTER-TERMINATOR")).toContain("FIRST semicolon");
		expect(diagnosticFixHint("zero_based_array_index")).toContain("1-based");
		expect(diagnosticFixHint("unknown_made_up_rule")).toBeNull();
		expect(diagnosticFixHint("__proto__")).toBeNull();
		expect(diagnosticFixHint("constructor")).toBeNull();

		const formatted = formatDiagnosticsForPrompt(
			[
				{ line: 30, severity: 3, code: "style_note", message: "Info note should be excluded" },
				{ line: 18, column: 4, severity: 2, code: "prefer_exitcase", message: "Missing :EXITCASE" },
				{ line: 5, column: 2, severity: 1, code: "direct_procedure_call", message: "Direct call Foo()" },
			],
			"src/DueDates/Calc.ssl",
		);
		expect(formatted).toContain("1 error, 1 warning");
		expect(formatted).not.toContain("Info note should be excluded");
		// Error on line 5 must appear before Warning on line 18, both with rule-code hints.
		const errIdx = formatted.indexOf("ERROR Line 5:2 [direct_procedure_call]");
		const warnIdx = formatted.indexOf("WARN Line 18:4 [prefer_exitcase]");
		expect(errIdx).toBeGreaterThan(-1);
		expect(warnIdx).toBeGreaterThan(errIdx);
		expect(formatted).toContain("Hint: Bare Name(...)");
		expect(formatted).toContain("Hint: End each :CASE");

		// Clean files (only info/hint) return empty string so zero noise is injected.
		expect(formatDiagnosticsForPrompt([{ line: 1, severity: 3, message: "info" }], "a.ssl")).toBe("");

		// DEF-4: Non-SSL diagnostics (docs/plan) must use accurate "LIVE DIAGNOSTICS" header, never "STARLIMS-LSP".
		const docDiag = formatDiagnosticsForPrompt(
			[{ line: 4, severity: 1, code: "json", source: "docs", message: "Unexpected token" }],
			"docs/spec.json",
		);
		expect(docDiag).toContain("LIVE DIAGNOSTICS FOR docs/spec.json (1 error, 0 warnings):");
		expect(docDiag).not.toContain("STARLIMS-LSP");

		// Respects maxItems cap with overflow summary.
		const many = Array.from({ length: 10 }, (_, idx) => ({ line: idx + 1, severity: 1, code: "comment_termination", message: `Err ${idx + 1}` }));
		const capped = formatDiagnosticsForPrompt(many, "big.ssl", 3, 5000);
		expect(capped).toContain("and 7 more diagnostic(s)");
		expect(formatDiagnosticWithHint({ line: 9, severity: 1, code: "try_requires_handler", message: "Bare TRY" })).toContain(":CATCH");
	});

	test("[REQ-09][REQ-11] buildReviewFixPrompt extracts only failed checks, includes diagnostic notes & blocked reason, and caps huge code", () => {
		const prompt = buildReviewFixPrompt({
			title: "Agent proposal: src/Sample.ssl",
			fileLabel: "src/Sample.ssl",
			checks: [
				{ label: "Size", ok: null, detail: "1.2 KB" },
				{ label: "Procedures unchanged", ok: true },
				{ label: "No SSL errors", ok: false, detail: "1 error — Line 4: Missing semicolon" },
			],
			note: "- ERROR Line 4 [missing_semicolon]: Missing semicolon",
			proposed: ":PROCEDURE Demo;\n\t:RETURN 1\n:ENDPROC;\n",
			language: "ssl",
		});
		expect(prompt).toContain("Agent proposal: src/Sample.ssl");
		expect(prompt).toContain("No SSL errors: 1 error");
		expect(prompt).not.toContain("Procedures unchanged");
		expect(prompt).toContain("ERROR Line 4 [missing_semicolon]");
		expect(prompt).toContain("```ssl");

		const huge = buildReviewFixPrompt({
			title: "Huge",
			checks: [{ label: "No SSL errors", ok: false }],
			proposed: "x".repeat(8000),
			language: "ssl",
			maxCodeChars: 200,
		});
		expect(huge).toContain("truncated (7800 chars omitted)");
	});
});

describe("ADR 0058: Tidy & Planning Mode upgraded prompts, retry hints & graceful skill fallback", () => {
	test("[REQ-14] a comment with both endings, `; */`, is told to lose the `*/` and not the semicolon", () => {
		// The server's own words are to remove the ';', which leaves C's comment, and that swallows the next line.
		const told = formatDiagnosticWithHint({ line: 3, severity: 1, code: "comment_text_after_terminator", message: "remove the ';' from the comment text" });
		expect(told).toContain("take the '*/' away and keep the ';': /* text;");
		expect(diagnosticFixHint("comment_swallows_code")).toContain("Put ';' where the comment is to end, in the place of the '*/'");
		expect(SSL_ESSENTIALS_GUARDRAIL).toContain("`/* text; */` leaves a stray `*/`");
		// The heading that stands right below the rules ends in `*/;`: they may not call that wrong.
		expect(SSL_ESSENTIALS_GUARDRAIL).not.toContain("no */ anywhere");
	});

	test("[REQ-14] a data source whose header lost its colon is told so, where the server names only the '@'", () => {
		// Read as SSL for want of the colon, every form of the parameter is an unknown token: the agent tried them all.
		const told = formatDiagnosticWithHint({ line: 3, severity: 1, code: "unknown_token", message: "Unknown token: '@'" });
		expect(told).toContain('`:PARAMETERS sId := "";`');
		expect(told).toContain("with its colon");
	});

	test("[REQ-14] a new script is shown with its procedure whole, and told when all of it stands in one", () => {
		// The example was a :PROCEDURE line alone, after "the main steps": three scripts of three were made with a body that
		// nobody calls, and without the procedure their ticket named.
		const layout = sslLayout();
		const procedure = layout.slice(layout.indexOf(":PROCEDURE MissingStock;"));
		expect(procedure).toMatch(/^:PROCEDURE MissingStock;\n\t:PARAMETERS sItemId;\n[\s\S]+?\n\t:RETURN [^\n]+;\n:ENDPROC;\n```/);
		expect(layout).toContain('Called as Category.Script.Name, which is what "script Category.Script, procedure Name" means');
		expect(layout).toContain("each closed by :ENDPROC; before the next begins");
	});

	test("[REQ-14] a new script is to look like those the project has, and only without any like ours", () => {
		// Forty inherited scripts had a heading of two lines, and the agent's had our twelve, with empty blocks for changes.
		const theirs = "/*\n * What is due this week\n;\n:PROCEDURE DueThisWeek;";
		const layout = sslLayout({ name: "src/Reports/Due.ssl", begins: theirs });
		expect(layout).toContain(`src/Reports/Due.ssl begins so:\n\`\`\`ssl\n${theirs}`);
		expect(layout).not.toContain("Description.. :");
		expect(layout).not.toContain("each under a comment of this form");
		expect(layout).toContain("each closed by :ENDPROC; before the next begins");
		expect(sslLayout()).toContain("Description.. :");
	});

	test("[REQ-14] how a list of changes in a heading is kept is told only where some script has one", () => {
		const theirs = { name: "src/Reports/Due.ssl", begins: "/*\n * What is due this week\n;" };
		const without = sslLayout({ ...theirs, keepsChanges: false });
		expect(without).not.toContain("Modification");
		expect(without).toContain("has no list of its changes gets none");
		for (const layout of [sslLayout(), sslLayout({ ...theirs, keepsChanges: true })]) {
			expect(layout).toContain("ends in an empty Modification block, write it there");
			expect(layout).not.toContain("has no list of its changes gets none");
		}
	});

	test("[REQ-14] tidy prompt injects SSL_ESSENTIALS_GUARDRAIL on code steps, baseline LSP diagnostics, and built-in skill fallback", () => {
		const codePrompt = buildTidyPrompt({
			step: { skill: "ssl-tidy-guards", title: "Guards", kind: "code" },
			index: 1,
			fileRel: "src/Demo.ssl",
			noteRel: "design/src/Demo.tidy.md",
			text: ":PROCEDURE Run;\n\t:RETURN 1;\n:ENDPROC;\n",
			note: "# Note",
			baselineDiagnostics: "LIVE STARLIMS-LSP DIAGNOSTICS FOR src/Demo.ssl (1 error, 0 warnings):",
			skillFallback: fallbackSkillPrompt("ssl-tidy-guards")!,
		});
		expect(codePrompt).toContain("BUILT-IN STARTER SKILL (ssl-tidy-guards)");
		expect(codePrompt).toContain("STARLIMS 12 SSL NON-NEGOTIABLES");
		expect(codePrompt).toContain("LIVE STARLIMS-LSP DIAGNOSTICS FOR src/Demo.ssl");

		// Step 1 (Context note) gets baseline diagnostics and fallback without code-only guardrail bloat.
		const ctxPrompt = buildTidyPrompt({
			step: { skill: "ssl-tidy-context", title: "Context", kind: "note" },
			index: 0,
			fileRel: "src/Demo.ssl",
			noteRel: "design/src/Demo.tidy.md",
			text: ":PROCEDURE Run;\n\t:RETURN 1;\n:ENDPROC;\n",
			note: null,
			found: "(none found in the workspace)",
			baselineDiagnostics: "LIVE STARLIMS-LSP DIAGNOSTICS FOR src/Demo.ssl: 0 errors, 0 warnings.",
			skillFallback: fallbackSkillPrompt("ssl-tidy-context")!,
		});
		expect(ctxPrompt).toContain("BUILT-IN STARTER SKILL (ssl-tidy-context)");
		expect(ctxPrompt).toContain("LIVE STARLIMS-LSP DIAGNOSTICS FOR src/Demo.ssl: 0 errors, 0 warnings.");
		expect(ctxPrompt).not.toContain("STARLIMS 12 SSL NON-NEGOTIABLES");
	});

	test("[REQ-20][REQ-23][ERR-07] Planning unitPrompt/testsPrompt/targetedTestsPrompt inject guardrails + fallback, and judgeUnit attaches STARLIMS retry hints", () => {
		const plan: Plan = {
			version: 1,
			title: "Due Dates",
			targets: ["src/DueDates/Calc.ssl"],
			nodes: [
				{ id: "n1", kind: "start", text: "Start" },
				{ id: "n2", kind: "step", text: "Compute turnaround" },
				{ id: "n3", kind: "end", text: "Return due date" },
			],
			edges: [
				{ from: "n1", to: "n2" },
				{ from: "n2", to: "n3" },
			],
			groups: [],
		};
		const unit: BuildUnit = {
			name: "CalcTurnaround",
			script: "src/DueDates/Calc.ssl",
			parameters: ["sTier"],
			nodes: ["n2"],
			calls: [],
			status: "pending",
			attempts: 0,
		};

		const up = unitPrompt(plan, "Spec body", unit, [], "", "", "", fallbackSkillPrompt("ssl-new-procedure")!);
		expect(up).toContain("STARLIMS 12 SSL NON-NEGOTIABLES");
		expect(up).toContain("BUILT-IN STARTER SKILL (ssl-new-procedure)");

		const problems = judgeUnit({
			unit,
			code: ":PROCEDURE CalcTurnaround;\n\t:PARAMETERS sTier;\n\tHelper(sTier);\n:ENDPROC;\n",
			before: [],
			after: [{ line: 3, severity: 1, code: "direct_procedure_call", message: "Direct procedure call Helper" }],
			existing: [],
			symbols: [{ name: "CalcTurnaround", parameters: ["sTier"] }],
			edges: [],
			planned: ["CalcTurnaround"],
			mustCall: [],
			size: { bytes: 80, codeLines: 4 },
			limits: { bytes: 50_000, codeLines: 400 },
		});
		expect(problems.some((p) => p.includes("direct_procedure_call") && p.includes('DoProc("Name", {args})'))).toBe(true);
		const retry = retryPrompt(up, ":PROCEDURE CalcTurnaround;\n:ENDPROC;", problems);
		expect(retry).toContain('DoProc("Name", {args})');

		const { paths } = planPaths(plan);
		const tp = testsPrompt(
			plan,
			"DueDatesTests.ssl",
			paths,
			[{ name: "CalcTurnaround", callAs: "DueDates.Calc.CalcTurnaround", text: ":PROCEDURE CalcTurnaround;\n:ENDPROC;" }],
			"Spec body",
			"",
			fallbackSkillPrompt("ssl-unit-test")!,
		);
		expect(tp).toContain("STARLIMS 12 SSL NON-NEGOTIABLES");
		expect(tp).toContain("BUILT-IN STARTER SKILL (ssl-unit-test)");

		const ttp = targetedTestsPrompt(
			plan,
			"DueDatesTests.ssl",
			":PROCEDURE RunTests;\n:ENDPROC;",
			[1],
			paths,
			[{ name: "CalcTurnaround", callAs: "DueDates.Calc.CalcTurnaround", text: ":PROCEDURE CalcTurnaround;\n:ENDPROC;" }],
			"Spec body",
			"",
			fallbackSkillPrompt("ssl-unit-test")!,
		);
		expect(ttp).toContain("STARLIMS 12 SSL NON-NEGOTIABLES");
		expect(ttp).toContain("BUILT-IN STARTER SKILL (ssl-unit-test)");
	});

	test("[REQ-11][REQ-14][REQ-20][REQ-23] source contracts confirm graceful fallback (no hard skill-missing abort) and Fix with Agent gating", () => {
		const buildRunSrc = readFileSync(join(import.meta.dir, "..", "src", "view", "plan", "buildRun.ts"), "utf8");
		const testScriptSrc = readFileSync(join(import.meta.dir, "..", "src", "view", "plan", "testScript.ts"), "utf8");
		const tidySrc = readFileSync(join(import.meta.dir, "..", "src", "view", "agent", "tidy.ts"), "utf8");
		const reviewSrc = readFileSync(join(import.meta.dir, "..", "src", "view", "editor", "Review.tsx"), "utf8");

		expect(buildRunSrc).not.toContain("skill is not installed, and building needs it");
		expect(buildRunSrc).toContain("fallbackSkillPrompt(\"ssl-new-procedure\")");
		expect(testScriptSrc).not.toContain("skill is not installed, and writing the tests needs it");
		expect(testScriptSrc).toContain("fallbackSkillPrompt(\"ssl-unit-test\")");
		expect(tidySrc).toContain("fallbackSkillPrompt(step.skill)");
		expect(reviewSrc).toContain("!r.compare && !isReadOnly && (r.onFixWithAgent || r.mend)");
		expect(reviewSrc).toContain("Fix with Agent");

		// Visual-verify CSS ratchets (DEF-7): QuickPick labels WITHOUT .detail keep full flexible width;
		// labels WITH .detail reserve non-shrinking width up to 58% so Persona names never squeeze;
		// a slash command is read by its name, so the name stays whole and what is said of it gives way.
		const cssSrc = readFileSync(join(import.meta.dir, "..", "src", "view", "style.css"), "utf8");
		expect(cssSrc).toContain(".quickpick-dialog .item .label { flex: 0 1 auto; min-width: 0;");
		expect(cssSrc).toContain(".quickpick-dialog .item:has(> .detail) .label { flex: 0 0 auto; max-width: 58%; }");
		expect(cssSrc).toContain(".agent-slash-cmd { flex: none; max-width: 100%;");
		expect(reviewSrc).toContain("canShowFixWithAgent(r, isReadOnly()");
		expect(reviewSrc).toContain("canShowQuickFix(r, isReadOnly()");
	});
});

describe("ADR 0058: 27-theme WCAG AA contrast sweep for new chips and Fix with Agent button", () => {
	test("[CTR-08][CTR-13] .agent-ctx-diag and .review-fix-btn maintain >= 4.5:1 text contrast across all 27 built-in themes", () => {
		const classicVars = (raw: { colors: Record<string, string> }) => ({
			"--strong-fg": raw.colors["tab.activeForeground"] ?? raw.colors["editor.foreground"]!,
			"--side-bg": raw.colors["sideBar.background"]!,
			"--panel-bg": raw.colors["panel.background"]!,
			"--error": raw.colors["editorError.foreground"]!,
			"--warning": raw.colors["editorWarning.foreground"]!,
		});
		const classicThemes = [
			{ name: "studio-dark", vars: classicVars(darkTheme as { colors: Record<string, string> }) },
			{ name: "studio-light", vars: classicVars(lightTheme as { colors: Record<string, string> }) },
		];
		const oklchThemes = allOklchThemes().map((entry) => ({
			name: entry.id,
			vars: studioVars(entry.studio),
		}));
		const all27 = [...classicThemes, ...oklchThemes];
		expect(all27.length).toBe(27);

		for (const t of all27) {
			const strongFg = t.vars["--strong-fg"]!;
			const sideBg = t.vars["--side-bg"]!;
			const panelBg = t.vars["--panel-bg"]!;
			const err = t.vars["--error"]!;
			const warn = t.vars["--warning"]!;

			const diagBg = mixHex(err, 12, sideBg);
			const fixBg = mixHex(warn, 12, panelBg);
			const fixHoverBg = mixHex(warn, 20, panelBg);

			expect(contrast(strongFg, diagBg)).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(strongFg, fixBg)).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(strongFg, fixHoverBg)).toBeGreaterThanOrEqual(TEXT);
		}
	});
});
