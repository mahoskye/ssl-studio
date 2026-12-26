/**
 * What is drawn beside the commits of the graph: one lane for each line of history that goes on. A commit stands in
 * the lane that waits for it, a merge opens one more, and a lane ends at the commit where its branch began.
 */

/** A line in the upper half of a row, in its lower half, or past the commit through all of it. Lanes count from 0. */
export type LaneLine = { part: "top" | "bottom" | "through"; from: number; to: number; colour: number };
export type LaneRow = {
	/** The lane the commit stands in. */
	at: number;
	colour: number;
	/** How many lanes the row is wide. */
	lanes: number;
	lines: LaneLine[];
	/** The lanes that go on below the row, for what is shown between it and the next one. */
	below: { lane: number; colour: number }[];
};

/** So many colours take turns. Colour 0 is that of the branch that is checked out. */
export const LANE_COLOURS = 5;

/** The rows for commits in git's order: each of them before its parents. */
export function commitLanes(commits: readonly { sha: string; parents: readonly string[] }[]): LaneRow[] {
	let open: { sha: string; colour: number }[] = [];
	let used = 0;
	const next = () => used++ % LANE_COLOURS;
	return commits.map((commit) => {
		const lines: LaneLine[] = [];
		const waiting = open.findIndex((lane) => lane.sha === commit.sha);
		const at = waiting < 0 ? open.length : waiting;
		const colour = open[at]?.colour ?? next();
		const after: typeof open = [];
		open.forEach((lane, from) => {
			if (lane.sha === commit.sha) lines.push({ part: "top", from, to: at, colour: lane.colour });
			// The first parent goes on in the lane of the commit.
			if (from === at && commit.parents.length) after.push({ sha: commit.parents[0]!, colour });
			else if (lane.sha !== commit.sha) after.push(lane);
		});
		if (waiting < 0 && commit.parents.length) after.push({ sha: commit.parents[0]!, colour });
		const own = after.findIndex((lane) => !open.includes(lane));
		open.forEach((lane, from) => {
			if (lane.sha !== commit.sha) lines.push({ part: "through", from, to: after.indexOf(lane), colour: lane.colour });
		});
		if (own >= 0) lines.push({ part: "bottom", from: at, to: own, colour });
		for (const parent of commit.parents.slice(1)) {
			let to = after.findIndex((lane, i) => lane.sha === parent && i !== own);
			if (to < 0) to = after.push({ sha: parent, colour: next() }) - 1;
			lines.push({ part: "bottom", from: at, to, colour: after[to]!.colour });
		}
		const lanes = Math.max(open.length, after.length, at + 1);
		open = after;
		return { at, colour, lanes, lines, below: after.map((lane, i) => ({ lane: i, colour: lane.colour })) };
	});
}
