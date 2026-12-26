// The lines beside the commits of the graph: which branch a commit was made on, and where it came in.
import { For } from "solid-js";
import type { LaneLine, LaneRow } from "../../shared/commitLanes";

/** How far apart two lanes are, and where the first of them runs, in pixels. */
const GAP = 10;
const FIRST = 7;
/** More lanes than these are cut off: what the commit says matters more. */
const MOST = 8;

const x = (lane: number) => FIRST + Math.min(lane, MOST) * GAP;
export const lanesWidth = (lanes: number) => x(lanes - 1) + FIRST;

/** The height counts as 100, however high the row is drawn. */
const path = ({ part, from, to }: LaneLine) => {
	const [a, b] = [x(from), x(to)];
	if (part === "top") return a === b ? `M${a} 0V50` : `M${a} 0C${a} 35 ${b} 20 ${b} 50`;
	if (part === "bottom") return a === b ? `M${a} 50V100` : `M${a} 50C${a} 80 ${b} 65 ${b} 100`;
	return a === b ? `M${a} 0V100` : `M${a} 0C${a} 50 ${b} 50 ${b} 100`;
};

/** The lanes of one row, with its commit. */
export function CommitLanes(props: { row: LaneRow; head: boolean; merge: boolean }) {
	const width = () => lanesWidth(props.row.lanes);
	return (
		<span class="git-graph-rail" aria-hidden="true" style={{ width: `${width()}px` }}>
			<svg viewBox={`0 0 ${width()} 100`} preserveAspectRatio="none">
				<For each={props.row.lines}>{(line) => <path class={`git-lane-${line.colour}`} d={path(line)} />}</For>
			</svg>
			<span class={[`git-graph-node git-lane-${props.row.colour}`, { head: props.head, merge: props.merge }]} style={{ left: `${x(props.row.at)}px` }} />
		</span>
	);
}

/** The lanes that go on beside the files of a commit. */
export function LanesBelow(props: { row: LaneRow }) {
	return <For each={props.row.below}>{(each) => <span class={`git-graph-below git-lane-${each.colour}`} aria-hidden="true" style={{ left: `${x(each.lane)}px` }} />}</For>;
}
