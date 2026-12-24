// The document list while the folder keeps changing: a self-test on a slow Mac waited eight seconds for a document
// that was there, and the list never showed it.
import { describe, expect, test } from "bun:test";
import { keepAsking } from "../src/view/asyncQuery";

function list(answer: (n: number) => Promise<string>, times: { quiet?: number; longest?: number; patience?: number } = {}) {
	const shown: string[] = [];
	const busy: boolean[] = [];
	let asked = 0;
	const kept = keepAsking({ ask: () => answer(++asked), show: (v) => shown.push(v), fail: (e: any) => shown.push(`failed: ${e.message}`), busy: (b) => busy.push(b), quiet: 30, longest: 120, ...times });
	return { ...kept, shown, busy, asked: () => asked };
}

describe("a list that is asked for again whenever something changes", () => {
	test("[STATE-02] is brought up to date while the changes go on, also when each answer takes longer than the next change", async () => {
		const docs = list(async (n) => (await Bun.sleep(60), `list ${n}`));
		const changes = setInterval(docs.changed, 10);
		docs.changed();
		await Bun.sleep(700);
		clearInterval(changes);
		expect(docs.shown.length).toBeGreaterThanOrEqual(2);
		// And it ends with an answer to a question asked after the last change.
		const last = docs.asked();
		await Bun.sleep(400);
		expect(docs.asked()).toBeGreaterThan(last - 1);
		expect(docs.shown.at(-1)).toBe(`list ${docs.asked()}`);
		expect(docs.busy.at(-1)).toBe(false);
	});

	test("[STATE-02] a burst of changes asks once", async () => {
		const docs = list(async (n) => `list ${n}`);
		for (let i = 0; i < 20; i++) docs.changed();
		await Bun.sleep(150);
		expect(docs.asked()).toBe(1);
	});

	test("[STATE-02] a change while the question is under way asks once more after it", async () => {
		const answers: ((v: string) => void)[] = [];
		const docs = list(() => new Promise((done) => answers.push(done)));
		docs.changed();
		await Bun.sleep(60);
		docs.changed();
		docs.changed();
		answers[0]!("before");
		await Bun.sleep(80);
		expect([docs.shown, docs.asked(), docs.busy.at(-1)]).toEqual([["before"], 2, true]);
		answers[1]!("after");
		await Bun.sleep(0);
		expect([docs.shown, docs.busy.at(-1)]).toEqual([["before", "after"], false]);
	});

	test("[STATE-02] after stop, as when another folder is opened, an answer that comes late is not shown", async () => {
		const answers: ((v: string) => void)[] = [];
		const docs = list(() => new Promise((done) => answers.push(done)));
		docs.changed();
		await Bun.sleep(60);
		docs.stop();
		docs.changed();
		answers[0]!("the old folder's");
		await Bun.sleep(80);
		answers[1]!("the new folder's");
		await Bun.sleep(0);
		expect(docs.shown).toEqual(["the new folder's"]);
	});

	test("[STATE-02] a question nobody answers does not hold up the next for good", async () => {
		const docs = list((n) => (n === 1 ? new Promise(() => {}) : Promise.resolve(`list ${n}`)), { patience: 100 });
		docs.changed();
		await Bun.sleep(200);
		docs.changed();
		await Bun.sleep(80);
		expect(docs.shown).toEqual(["list 2"]);
	});
});
