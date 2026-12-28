// A plan's whole life in the real desktop window, with the recorded fake in place of a model
// (`hutch run selftest-cycle`, on a copy of the sample workspace): build, follow a link, change
// the chart and rebuild, see drift, write the tests. The window cannot be scripted from outside,
// so this presses the same buttons from inside it.
import { runEditorTool, undoChanges } from "./agent/editorTools";
import { backend, fileExists } from "./backend";
import { baseName, joinPath } from "../shared/paths";
import { showPanel } from "./panels/registry";
import { parsePlan, printPlan } from "./plan/model";
import { requestPlanPaletteTab } from "./plan/planBridge";
import { noteSlow } from "./selftestDocs";
import { applyText, canonical, documents, openFile, state } from "./state";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(get: () => T | undefined | null | false, ms = 30000): Promise<T | null> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const value = get();
		if (value) return value;
		await wait(100);
	}
	return null;
}
const visibleAssistant = () => document.querySelector<HTMLElement>(".plan-assist:not([hidden])");
const button = (text: RegExp, root: ParentNode = document) =>
	[...root.querySelectorAll("button")].find((b) => !b.closest("[hidden]") && text.test(b.innerText.trim()) && !b.disabled);
async function press(text: RegExp, scope: () => ParentNode | null = () => document) {
	const found = await until(() => {
		const root = scope();
		return root ? button(text, root) : null;
	});
	if (!found) throw new Error(`no button matching ${text}`);
	found.click();
}
const pressAssistant = (text: RegExp) => press(text, visibleAssistant);
const assistant = () => visibleAssistant()?.innerText ?? "";

/** Runs each step in turn, and stops at the first that fails: the later ones build on it. */
export async function selftestCycle(plan: string): Promise<Record<string, boolean | string>> {
	const steps: Record<string, boolean | string> = {};
	const root = state.workspace!.root;
	const script = canonical(joinPath(root, "Sample", "Release.ssl"));
	const planPath = canonical(plan);
	const text = () => documents.get(script)?.model.getValue() ?? "";
	const toPlan = async () => {
		await openFile(planPath);
		showPanel("palette");
		requestPlanPaletteTab("assistant");
		await until(() => visibleAssistant());
	};
	const step = async (name: string, work: () => Promise<boolean | null | undefined | void>) => {
		const from = performance.now();
		const outcome = await work();
		steps[name] = outcome !== false && outcome !== null;
		noteSlow(steps, name, from);
		if (!steps[name]) throw new Error(`step failed: ${name}`);
	};
	/** Plan doc, approve, build, review, accept. */
	const buildIt = async (start: RegExp, accept: RegExp) => {
		await pressAssistant(/^Write plan doc$/);
		await press(/^Approve the plan doc$/);
		await pressAssistant(start);
		await pressAssistant(/^Review /);
		await press(accept);
		await until(() => baseName(state.groups[state.activeGroup]?.active ?? "") === "Release.ssl");
	};
	try {
		await step("planOpens", async () => {
			await toPlan();
			return Boolean(document.querySelector(".plan-node"));
		});
		await step("builds", async () => {
			await buildIt(/^Build$/, /^Accept and create the file$/);
			return text().includes(":PROCEDURE ReleaseSample");
		});
		await step("linksShow", async () => {
			await toPlan();
			return Boolean(await until(() => document.querySelector(".plan-built")));
		});
		await step("linkOpensCode", async () => {
			const linked = document.querySelector(".plan-built")?.closest(".plan-node");
			linked?.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
			return Boolean(await until(() => baseName(state.groups[state.activeGroup]?.active ?? "") === "Release.ssl" && state.cursor.line > 1));
		});
		await step("driftAgrees", async () => {
			await toPlan();
			return Boolean(await until(() => assistant().includes("They agree")));
		});
		await step("driftReports", async () => {
			const whole = text();
			const broken = whole.replace(/ExecFunction\("Regions\.IsUsableId", \{\w+\}\)/, ".T.");
			if (broken === whole) return false;
			applyText(script, broken);
			const found = await until(() =>
				[...(visibleAssistant()?.querySelectorAll(".plan-drift") ?? [])].some((d) => d.textContent?.includes("IsUsableId")),
			);
			applyText(script, whole);
			return Boolean(found && (await until(() => assistant().includes("They agree"))));
		});
		await step("changeShows", async () => {
			applyText(script, `${text().trimEnd()}\n\n/* A note kept by hand;\n`);
			const parsed = parsePlan(documents.get(planPath)!.model.getValue()).plan!;
			applyText(planPath, printPlan({ ...parsed, nodes: parsed.nodes.map((n) => (n.id === "n4" ? { ...n, notes: "Inside a transaction, and logged." } : n)) }));
			return Boolean(await until(() => assistant().includes("Since it was built") && assistant().includes("Rebuild what changed") === false));
		});
		await step("rebuildsInPlace", async () => {
			await buildIt(/^Rebuild what changed$/, /^Accept into the editor$/);
			return text().includes("/* A note kept by hand;") && (text().match(/:PROCEDURE ReleaseSample/g)?.length ?? 0) === 1;
		});
		await step("changeSettles", async () => {
			await toPlan();
			return Boolean(await until(() => !assistant().includes("Since it was built")));
		});
		await step("writesTests", async () => {
			await pressAssistant(/^Write the test script$/);
			await press(/^Accept and create the file$/);
			const tests = canonical(joinPath(root, "Sample", "ReleaseTests.ssl"));
			await until(() => documents.has(tests));
			return (await backend.read(tests)).text.includes(":PROCEDURE RunTests");
		});
		// Only the app has a recycle bin, so the way back from a file the agent made is gone through here.
		await step("agentFileUndone", async () => {
			const made = canonical(joinPath(root, "Sample", "AgentMade.ssl"));
			showPanel("agent");
			await runEditorTool({ name: "create", args: { path: "Sample/AgentMade.ssl", text: ":DECLARE nCount;\nnCount := 1;\n" } });
			const mended = await runEditorTool({ name: "edit", args: { path: "Sample/AgentMade.ssl", old_text: "nCount := 1;", new_text: "nCount := 2;" } });
			if (mended.failed || !(await fileExists(made)) || !(await until(() => button(/^Undo$/, document.querySelector(".agent-changes") ?? document)))) return false;
			await undoChanges([made]);
			return !(await fileExists(made)) && Boolean(await until(() => !state.groups.some((g) => g.tabs.includes(made))));
		});
	} catch (e: any) {
		steps.failed = String(e?.message ?? e);
		// What the window showed then: the machine it failed on may be one nobody can look at.
		steps.shown = JSON.stringify({
			active: baseName(state.groups[state.activeGroup]?.active ?? ""),
			notices: state.notices.slice(-6).map((n) => n.text.slice(0, 300)),
			assistant: assistant().slice(0, 600),
			built: parsePlan(documents.get(planPath)?.model.getValue() ?? "").plan?.built ?? null,
		});
	}
	return steps;
}
