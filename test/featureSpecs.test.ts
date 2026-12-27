// CI gate for SSL Studio living feature specs (docs/features/*.md) and the
// writing site (site/). Ensures every Active spec maintains 1:1 traceability
// between declared IDs (REQ/KNOB/CTR/STATE/ERR) and Section 6 verification
// rows, every PASS ID is tagged in automated tests, docs/features/README.md
// says how many IDs have a break that a test notices (ADR 0061: PASS here only
// means that a test names the ID), and site/ entries stay self-contained and clean.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileLinks } from "../src/shared/docLinks";
import { checkTables } from "../src/shared/docTables";
import { breaks } from "./breaks";

const REPO_ROOT = resolve(import.meta.dir, "..");
const FEATURES_DIR = join(REPO_ROOT, "docs", "features");
const TEST_DIR = join(REPO_ROOT, "test");
const SITE_DIR = join(REPO_ROOT, "site");

const SPEC_ID_RE = /\b((?:REQ|KNOB|CTR|STATE|ERR)-\d+)\b/g;
const VERIFICATION_ROW_RE = /^\|\s*`((?:REQ|KNOB|CTR|STATE|ERR)-\d+)`\s*\|\s*`?(PASS|FAIL|UNVERIFIED|WAIVED)`?\s*\|/;

interface ParsedSpec {
	file: string;
	status: string;
	isActive: boolean;
	inferredCount: number;
	declaredIds: Set<string>;
	verifiedRows: Map<string, { status: "PASS" | "FAIL" | "UNVERIFIED" | "WAIVED"; testFiles: string[] }>;
}

const TEST_REF_RE = /test\/[A-Za-z0-9_.-]+\.test\.ts/g;

function parseFeatureSpec(file: string): ParsedSpec {
	const raw = readFileSync(join(FEATURES_DIR, file), "utf8");
	const lines = raw.split(/\r?\n/);
	const statusMatch = raw.match(/\*\*Status:\*\*\s*([^\n|]+)/);
	const status = (statusMatch?.[1] ?? "").replace(/`/g, "").trim();
	const isActive = /^active\b/i.test(status);

	let section = "";
	const declaredIds = new Set<string>();
	const verifiedRows = new Map<string, { status: "PASS" | "FAIL" | "UNVERIFIED" | "WAIVED"; testFiles: string[] }>();

	for (const line of lines) {
		const h2 = /^##\s+(.+)$/.exec(line);
		if (h2) {
			section = h2[1]!.trim().toLowerCase();
			continue;
		}
		if (section.startsWith("6.") || section.includes("verification")) {
			const row = VERIFICATION_ROW_RE.exec(line);
			if (row) {
				const testFiles = [...new Set([...line.matchAll(TEST_REF_RE)].map((m) => m[0]!))];
				verifiedRows.set(row[1]!, {
					status: row[2] as "PASS" | "FAIL" | "UNVERIFIED" | "WAIVED",
					testFiles,
				});
			}
		} else if (!section.startsWith("5.") && !section.includes("design delta") && !section.startsWith("7.") && !section.includes("open question")) {
			const firstCell = /^\|\s*`((?:REQ|KNOB|CTR|STATE|ERR)-\d+)`\s*\|/.exec(line);
			if (firstCell) declaredIds.add(firstCell[1]!);
		}
	}

	const inferredCount = (raw.match(/\[inferred\]/gi) ?? []).length;
	return { file, status, isActive, inferredCount, declaredIds, verifiedRows };
}

function collectTestTagsByFile(): Map<string, Set<string>> {
	const byFile = new Map<string, Set<string>>();
	for (const entry of readdirSync(TEST_DIR)) {
		if (!entry.endsWith(".test.ts")) continue;
		const text = readFileSync(join(TEST_DIR, entry), "utf8");
		const tags = new Set<string>();
		for (const m of text.matchAll(SPEC_ID_RE)) tags.add(m[1]!);
		byFile.set(`test/${entry}`, tags);
	}
	return byFile;
}

describe("Living feature specs CI traceability gate (docs/features/)", () => {
	const specFiles = readdirSync(FEATURES_DIR)
		.filter((f) => f.endsWith(".md") && f !== "README.md")
		.sort();

	test("every living feature spec keeps 1:1 traceability, ADR 0008 tables, and Active PASS test tags", () => {
		expect(specFiles.length).toBeGreaterThanOrEqual(18);
		const tagsByFile = collectTestTagsByFile();

		for (const file of specFiles) {
			const spec = parseFeatureSpec(file);
			const text = readFileSync(join(FEATURES_DIR, file), "utf8");

			// ADR 0008 table bounds
			expect({ file, findings: checkTables(text) }).toEqual({ file, findings: [] });

			// 1:1 parity between declared IDs in Sections 2–4 and Section 6 verification rows
			const missingInMatrix = [...spec.declaredIds].filter((id) => !spec.verifiedRows.has(id));
			const orphanInMatrix = [...spec.verifiedRows.keys()].filter((id) => !spec.declaredIds.has(id));
			expect({ file, missingInMatrix }).toEqual({ file, missingInMatrix: [] });
			expect({ file, orphanInMatrix }).toEqual({ file, orphanInMatrix: [] });
			expect(spec.verifiedRows.size).toBeGreaterThan(0);

			if (spec.isActive) {
				expect({ file, inferredCount: spec.inferredCount }).toEqual({ file, inferredCount: 0 });
				const nonPass = [...spec.verifiedRows.entries()].filter(([, row]) => row.status !== "PASS");
				expect({ file, nonPass }).toEqual({ file, nonPass: [] });

				// Every referenced test file must exist, and every PASS ID must be tagged in one of its spec's test files
				const specTestFiles = new Set<string>();
				for (const row of spec.verifiedRows.values()) {
					for (const tf of row.testFiles) {
						expect({ file, missingTestFile: tf, exists: tagsByFile.has(tf) }).toEqual({
							file,
							missingTestFile: tf,
							exists: true,
						});
						specTestFiles.add(tf);
					}
				}
				const untagged: string[] = [];
				for (const [id, row] of spec.verifiedRows.entries()) {
					const pool = row.testFiles.length > 0 ? row.testFiles : [...specTestFiles];
					if (!pool.some((tf) => tagsByFile.get(tf)?.has(id))) untagged.push(id);
				}
				expect({ file, untagged }).toEqual({ file, untagged: [] });
			}
		}
	});

	test("docs/features/README.md says of each feature how many of its IDs have a break that a test notices", () => {
		const readme = readFileSync(join(FEATURES_DIR, "README.md"), "utf8");
		expect(checkTables(readme)).toEqual([]);
		const shown = [...readme.matchAll(/^\|\s*`W\d+`\s*\|\s*\[[^\]]+\]\(([^)]+\.md)\)\s*\|\s*(\d+ of \d+)\s*\|/gm)].map((m) => [m[1]!, m[2]!]);
		const are = specFiles.map((file) => {
			const held = new Set(breaks.filter((each) => `${each.spec}.md` === file).map((each) => each.id));
			return [file, `${held.size} of ${parseFeatureSpec(file).verifiedRows.size}`];
		});
		expect(shown.toSorted()).toEqual(are.toSorted());
	});

	test("every link from one document of this repository to a file of it leads there", () => {
		const docs = [...readdirSync(join(REPO_ROOT, "docs"), { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".md")).map((path) => join(REPO_ROOT, "docs", path)), ...["README.md", "AGENTS.md"].map((name) => join(REPO_ROOT, name))];
		const links = docs.flatMap((doc) => fileLinks(readFileSync(doc, "utf8")).map(({ file, line }) => ({ doc, line, to: resolve(dirname(doc), file) })));
		expect(links.length).toBeGreaterThan(500);
		// Another repository beside this one is not there on every computer.
		expect(links.filter(({ to }) => to.startsWith(REPO_ROOT + sep) && !existsSync(to)).map(({ doc, line, to }) => `${doc}:${line} ${to}`)).toEqual([]);
	});
});

describe("Writing site integrity & public hygiene (site/)", () => {
	test("site/index.html post links resolve locally, use zero external scripts, and contain no legacy demo identifiers", () => {
		const indexHtml = readFileSync(join(SITE_DIR, "index.html"), "utf8");
		const postHrefs = [...indexHtml.matchAll(/<a\s+class="post"\s+href="([^"]+)"/g)].map((m) => m[1]!);
		expect(postHrefs.length).toBeGreaterThanOrEqual(7);

		const htmlFiles = [join(SITE_DIR, "index.html")];
		for (const href of postHrefs) {
			const clean = href.replace(/\/$/, "");
			const target = join(SITE_DIR, clean, "index.html");
			expect(existsSync(target)).toBe(true);
			htmlFiles.push(target);
		}

		for (const file of htmlFiles) {
			const html = readFileSync(file, "utf8");
			// Zero external CDN scripts or stylesheets
			expect(html).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
			expect(html).not.toMatch(/<link[^>]+href=["']https?:\/\//i);
			// Public repository hygiene (generic EQ-01 / Bench Unit 01 only)
			expect(html).not.toMatch(/\bBAL(?:-\d+)?\b|analytical\s+balance/i);
		}
	});
});
