// What the call graph and a plan's chart share: the maths of a view that pans
// and zooms, the arrow keys' nearest node, the width of a line of text, and a
// choice a view remembers. The maths is pure, and tested without a window.

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Rect = Point & Size;
export type View = { x: number; y: number; scale: number };

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The smallest text Fit may leave on screen, in pixels (ADR 0007: legible first). */
export const LEGIBLE_PX = 11;

/** The smallest scale at which text of this size can still be read. Never above 100 %. */
export const legibleScale = (fontPx: number, legiblePx = LEGIBLE_PX) => Math.min(1, legiblePx / fontPx);

/**
 * The view that shows the content whole, or as much of it as stays legible.
 * It never enlarges past 100 % and never shrinks below `floor`. Content that
 * fits is centred across and starts at the top; content that does not starts
 * at its near edge, or keeps `anchor` (a point of the content) in sight, and
 * the rest is reached by panning.
 */
export function fitView(content: Size, box: Size, options: { floor: number; margin?: number; anchor?: Point }): View {
	const margin = options.margin ?? 20;
	const across = (box.width - 2 * margin) / (content.width || 1);
	const down = (box.height - 2 * margin) / (content.height || 1);
	const scale = clamp(Math.min(across, down), Math.min(1, options.floor), 1);
	const place = (length: number, room: number, anchor: number | undefined, centre: boolean) => {
		const size = length * scale;
		if (size + 2 * margin <= room) return centre ? (room - size) / 2 : margin;
		const wanted = anchor === undefined ? margin : room / 2 - anchor * scale;
		return clamp(wanted, room - margin - size, margin);
	};
	return { x: place(content.width, box.width, options.anchor?.x, true), y: place(content.height, box.height, options.anchor?.y, false), scale };
}

/** Zooms by a factor, keeping the content under `point` (in the view's own pixels) where it is. */
export function zoomAt(view: View, point: Point, factor: number, min: number, max: number): View {
	if (!Number.isFinite(view.scale) || !(view.scale > 0) || !Number.isFinite(factor) || !(factor > 0)) return view;
	const scale = clamp(view.scale * factor, min, max);
	const k = scale / view.scale;
	return { scale, x: point.x - (point.x - view.x) * k, y: point.y - (point.y - view.y) * k };
}

/** What a wheel event says of itself: how far, on which axis, in which unit, and whether it is a pinch (Ctrl is held). */
export type Wheel = { deltaX: number; deltaY: number; deltaMode: number; ctrlKey?: boolean };

/**
 * One notch of a mouse wheel, in pixels, and what it zooms by: the step the wheel has always had here. Webviews
 * differ in what they report for a notch, from about 40 pixels (WebKit) to 100 or more (Chromium). This is the
 * least of them, and one event never zooms by more than a notch, so a notch is the same step in each.
 */
const WHEEL_NOTCH_PX = 40;
const WHEEL_NOTCH = 1.1;
/** A wheel that counts in lines or in pages, in pixels: a notch is three lines, and a page is more than a notch. */
const WHEEL_LINE_PX = 16;
const WHEEL_PAGE_PX = 800;

/**
 * The factor a wheel event zooms by; 1 is no zoom. Up zooms in, down zooms out, and by as much as the wheel
 * turned: a notch of a mouse wheel is 10 %, and a trackpad, which sends many small events for one movement of the
 * fingers, adds up to the same for the same distance. One event zooms by a notch at the most, however far it says
 * it went. A pinch (the browser sends it as a wheel event with Ctrl held, in hundredths of the change of scale)
 * follows the fingers. A movement that is more sideways than up or down is not a zoom at all.
 *
 * Every event used to zoom by 10 % whatever its size, so a trackpad shot through the whole range at a touch, and
 * one that only went sideways (deltaY 0) counted as "not up" and zoomed out.
 */
export function wheelZoom(wheel: Wheel): number {
	const unit = wheel.deltaMode === 1 ? WHEEL_LINE_PX : wheel.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
	const dy = wheel.deltaY * unit;
	if (!Number.isFinite(dy) || !dy || Math.abs(wheel.deltaX * unit) > Math.abs(dy)) return 1;
	const notch = Math.log(WHEEL_NOTCH);
	const turned = wheel.ctrlKey ? dy / 100 : (dy / WHEEL_NOTCH_PX) * notch;
	return Math.exp(-clamp(turned, -notch, notch));
}

/** A click as the pointer made it: its count (`detail`: 2 for the click that makes a double-click), when, and where. */
export type Click = { detail: number; at: number; x: number; y: number };

/** How soon after a click, in milliseconds, and how near it, in pixels, a click is its second when the count does not say. */
const SECOND_CLICK_MS = 400;
const SECOND_CLICK_PX = 5;
/**
 * The same when the count does say. The count is the window system's, of the two presses it paired, and the first
 * of that pair need not be the click remembered here: so the remembered click is held to the widest pair a system
 * makes. A double-click can be set slow for a hand that needs it, to five seconds on Windows, and the second tap
 * of a finger may land some tens of pixels from the first, where a mouse is given four or five.
 */
const COUNTED_CLICK_MS = 5000;
const COUNTED_CLICK_PX = 40;

/**
 * Whether a click is the second click of a double-click that began on a node: `onNode` is the click before it,
 * when that one was on a node. The window system's own count says so; where a webview starts the count again
 * because what is under the pointer is no longer what was clicked, a click that follows at once in the same place
 * says so too.
 *
 * A click on a node may lay the picture out again, so the second click of a double-click lands wherever the
 * node's place has come to be taken: on another node, or on none. Taken as a click of its own it focused that
 * other node, and the double-click opened nothing unless the layout happened not to move. The second click
 * therefore belongs to the node the first one was on, whatever it lands on. The first is not held back to wait
 * for it: a click shows its focus at once.
 *
 * The count alone used to be enough, with no bound on when or where the click before had been: a click counted 2
 * was taken for the second click of a node clicked twenty seconds earlier at the other side of the picture, and
 * opened it. However the count comes, a click far from the one before, or long after it, is not its second.
 */
export function secondClick(click: Click, onNode: Click | null): boolean {
	if (!onNode) return false;
	const after = click.at - onNode.at;
	const apart = Math.hypot(click.x - onNode.x, click.y - onNode.y);
	if (click.detail === 2) return after <= COUNTED_CLICK_MS && apart <= COUNTED_CLICK_PX;
	return click.detail < 2 && after <= SECOND_CLICK_MS && apart <= SECOND_CLICK_PX;
}

/** How far, in pixels, a press may move the picture and still be a click on what it is let go over. */
export const PAN_PX = 3;

/** What a click on the picture is: the end of a press that moved it, the second click of a double-click on `node`, or a click of its own. */
export type Heard<T> = { is: "pan" } | { is: "second"; node: T } | { is: "own" };

/**
 * The clicks on a picture's nodes, kept from one click to the next so that a double-click opens its own node
 * (`secondClick`). `heard` is given every click on the picture before any node hears it, with how far the pointer
 * moved the picture between the press and its release, and says what the click is. A click of its own goes on to
 * what it is on, and `onNode` is told when that is a node.
 *
 * A click is remembered until the next one is heard and no longer, whatever the next one is. A press that moved
 * the picture is not a click, and it used to leave the click before it remembered: the press after it, which the
 * window system counts as the second of that pair, then opened the node that had been clicked some time before.
 * Such a press is not the first click of anything either, so the one after it is a click of its own.
 */
export function nodeClicks<T>() {
	let last: (Click & { node: T }) | null = null;
	return {
		heard(click: Click, moved: number): Heard<T> {
			const first = last;
			last = null;
			if (moved > PAN_PX) return { is: "pan" };
			return first && secondClick(click, first) ? { is: "second", node: first.node } : { is: "own" };
		},
		onNode(click: Click, node: T) {
			last = { ...click, node };
		},
	};
}

/** Pans, as little as it takes, so a rectangle of the content is in sight. A rectangle larger than the view shows its start. */
export function reveal(view: View, rect: Rect, box: Size, margin = 24): View {
	const shift = (start: number, length: number, offset: number, room: number) => {
		const low = start * view.scale + offset;
		const high = (start + length) * view.scale + offset;
		if (low < margin) return margin - low;
		if (high > room - margin) return Math.max(room - margin - high, margin - low);
		return 0;
	};
	const dx = shift(rect.x, rect.width, view.x, box.width);
	const dy = shift(rect.y, rect.height, view.y, box.height);
	return dx || dy ? { ...view, x: view.x + dx, y: view.y + dy } : view;
}

/** The nearest box in a direction, for the arrow keys: one straight ahead beats a nearer one off to the side. */
export function nearest<T extends Rect>(boxes: readonly T[], here: T, dx: number, dy: number): T | undefined {
	const cx = (b: Rect) => b.x + b.width / 2;
	const cy = (b: Rect) => b.y + b.height / 2;
	let best: T | undefined;
	let score = Infinity;
	for (const b of boxes) {
		if (b === here) continue;
		const along = (cx(b) - cx(here)) * dx + (cy(b) - cy(here)) * dy;
		if (along <= 0) continue;
		const across = Math.abs((cx(b) - cx(here)) * dy) + Math.abs((cy(b) - cy(here)) * dx);
		if (along + across * 2 < score) (score = along + across * 2), (best = b);
	}
	return best;
}

// --- the width of text ---------------------------------------------------------

export type Measure = (text: string) => number;

const NARROW = new Set("iljtfrI.,:;'|!()[]{} ");
const WIDE = new Set("mwMW@%");

/**
 * A width for text when nothing can measure it: in a test, or before a view is
 * on screen. Proportions of a common sans-serif face, erring on the wide side,
 * so a box sized by it is not too small.
 */
export function estimateWidth(text: string, fontPx: number): number {
	let em = 0;
	for (const ch of text) em += NARROW.has(ch) ? 0.34 : WIDE.has(ch) ? 0.9 : /[A-Z0-9_]/.test(ch) ? 0.68 : 0.56;
	return em * fontPx;
}

/** Measures with a 2D canvas in the given CSS font, and estimates where there is none. */
export function canvasMeasure(font: string, fontPx: number): Measure {
	let context: CanvasRenderingContext2D | null | undefined;
	const seen = new Map<string, number>();
	return (text) => {
		const known = seen.get(text);
		if (known !== undefined) return known;
		if (context === undefined) {
			try {
				context = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
				if (context) context.font = font;
			} catch {
				context = null;
			}
		}
		const width = context ? context.measureText(text).width : 0;
		if (!(width > 0)) return text ? estimateWidth(text, fontPx) : 0;
		seen.set(text, width);
		return width;
	};
}

// --- a choice a view remembers ----------------------------------------------------

const PREFIX = "ssl-studio.";

/** What was chosen last time, or null: nothing chosen yet, or the webview keeps no storage. */
export function recall(key: string): string | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage.getItem(PREFIX + key);
	} catch {
		return null;
	}
}

export function remember(key: string, value: string) {
	try {
		if (typeof localStorage !== "undefined") localStorage.setItem(PREFIX + key, value);
	} catch {
		// Storage is full or forbidden: the choice lasts as long as the window.
	}
}

// --- lines as they are drawn ------------------------------------------------------

const at = (p: Point) => `${round(p.x)},${round(p.y)}`;
const round = (n: number) => Math.round(n * 10) / 10;

/**
 * A route of straight stretches drawn with its corners rounded, so the eye
 * follows it round a bend where a sharp corner reads as a crossing. A corner
 * is rounded by `radius`, or by half its shorter stretch where that is less.
 */
export function roundedPath(points: readonly Point[], radius = 8): string {
	if (points.length < 2) return "";
	let d = `M${at(points[0]!)}`;
	for (let i = 1; i < points.length - 1; i++) {
		const [before, corner, after] = [points[i - 1]!, points[i]!, points[i + 1]!];
		const into = Math.hypot(corner.x - before.x, corner.y - before.y);
		const out = Math.hypot(after.x - corner.x, after.y - corner.y);
		const r = Math.min(radius, into / 2, out / 2);
		if (!(r > 0.5)) {
			d += ` L${at(corner)}`;
			continue;
		}
		const start = { x: corner.x + ((before.x - corner.x) * r) / into, y: corner.y + ((before.y - corner.y) * r) / into };
		const end = { x: corner.x + ((after.x - corner.x) * r) / out, y: corner.y + ((after.y - corner.y) * r) / out };
		d += ` L${at(start)} Q${at(corner)} ${at(end)}`;
	}
	return `${d} L${at(points[points.length - 1]!)}`;
}

/**
 * A route ELK made as a spline: its start, then control points in threes
 * (two handles and the point they lead to), drawn as the curve it is. Points
 * that do not come in threes are joined straight.
 */
export function splinePath(points: readonly Point[]): string {
	if (points.length < 2) return "";
	let d = `M${at(points[0]!)}`;
	let i = 1;
	for (; i + 2 < points.length; i += 3) d += ` C${at(points[i]!)} ${at(points[i + 1]!)} ${at(points[i + 2]!)}`;
	for (; i < points.length; i++) d += ` L${at(points[i]!)}`;
	return d;
}

/** The point a given length along a spline (as `splinePath` draws it), from its start; its end when the spline is shorter. */
export function splinePoint(points: readonly Point[], length: number, steps = 12): Point {
	if (!points.length) return { x: 0, y: 0 };
	let here = points[0]!;
	let left = length;
	const walk = (to: Point): Point | null => {
		const step = Math.hypot(to.x - here.x, to.y - here.y);
		if (step >= left && step > 0) return { x: here.x + ((to.x - here.x) * left) / step, y: here.y + ((to.y - here.y) * left) / step };
		left -= step;
		here = to;
		return null;
	};
	let i = 1;
	for (; i + 2 < points.length; i += 3) {
		const [p0, p1, p2, p3] = [here, points[i]!, points[i + 1]!, points[i + 2]!];
		for (let k = 1; k <= steps; k++) {
			const t = k / steps;
			const u = 1 - t;
			const found = walk({
				x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
				y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
			});
			if (found) return found;
		}
	}
	for (; i < points.length; i++) {
		const found = walk(points[i]!);
		if (found) return found;
	}
	return here;
}

/**
 * Cleans an ELK polyline route before curve rounding:
 * 1) drops consecutive duplicate points (< 0.5px),
 * 2) removes redundant collinear intermediate waypoints,
 * 3) absorbs tiny orthogonal port-entry / port-exit micro-jogs (<= 14px) that ELK
 *    inserts across compound container boundaries, keeping the port stub aligned
 *    with the box & arrowhead while eliminating jagged 90-degree staircase kinks.
 */
export function cleanEdgePoints(points: readonly Point[]): Point[] {
	if (points.length <= 2) return points.map((p) => ({ x: p.x, y: p.y }));
	const dedup: Point[] = [{ x: points[0]!.x, y: points[0]!.y }];
	for (let i = 1; i < points.length; i++) {
		const p = points[i]!;
		const prev = dedup[dedup.length - 1]!;
		if (Math.hypot(p.x - prev.x, p.y - prev.y) >= 0.5) dedup.push({ x: p.x, y: p.y });
	}
	if (dedup.length <= 2) return dedup;

	const stripCollinear = (src: Point[]): Point[] => {
		if (src.length <= 2) return src;
		const out: Point[] = [src[0]!];
		for (let i = 1; i < src.length - 1; i++) {
			const a = out[out.length - 1]!;
			const b = src[i]!;
			const c = src[i + 1]!;
			const abx = b.x - a.x;
			const aby = b.y - a.y;
			const bcx = c.x - b.x;
			const bcy = c.y - b.y;
			const acLen = Math.hypot(c.x - a.x, c.y - a.y);
			const dot = abx * bcx + aby * bcy;
			if (dot > 0 && acLen > 0) {
				const cross = Math.abs(abx * (c.y - a.y) - aby * (c.x - a.x));
				if (cross / acLen < 0.5) continue;
			}
			out.push(b);
		}
		out.push(src[src.length - 1]!);
		return out;
	};

	let pts = stripCollinear(dedup);

	// Smooth tiny perpendicular micro-jogs right beside the start port (p0 -> p1 stub, p1 -> p2 micro-jog, p2 -> p3 main leg).
	if (pts.length >= 4) {
		const [p0, p1, p2, p3] = [pts[0]!, pts[1]!, pts[2]!, pts[3]!];
		const hStub = Math.abs(p1.y - p0.y) < 0.5 && Math.abs(p1.x - p0.x) <= 24;
		const vJog = Math.abs(p2.x - p1.x) < 0.5 && Math.abs(p2.y - p1.y) > 0.5 && Math.abs(p2.y - p1.y) <= 14;
		const hOut = (p3.x - p2.x) * (p1.x - p0.x) > 0 && Math.abs(p3.x - p2.x) >= 12;
		const vStub = Math.abs(p1.x - p0.x) < 0.5 && Math.abs(p1.y - p0.y) <= 24;
		const hJog = Math.abs(p2.y - p1.y) < 0.5 && Math.abs(p2.x - p1.x) > 0.5 && Math.abs(p2.x - p1.x) <= 14;
		const vOut = (p3.y - p2.y) * (p1.y - p0.y) > 0 && Math.abs(p3.y - p2.y) >= 12;
		if ((hStub && vJog && hOut) || (vStub && hJog && vOut)) {
			pts = [p0, p1, ...pts.slice(3)];
		}
	}

	// Smooth tiny perpendicular micro-jogs right beside the end port (p0 -> p1 main leg, p1 -> p2 micro-jog, p2 -> p3 stub).
	if (pts.length >= 4) {
		const n = pts.length;
		const [p0, p1, p2, p3] = [pts[n - 4]!, pts[n - 3]!, pts[n - 2]!, pts[n - 1]!];
		const hStub = Math.abs(p3.y - p2.y) < 0.5 && Math.abs(p3.x - p2.x) <= 24;
		const vJog = Math.abs(p2.x - p1.x) < 0.5 && Math.abs(p2.y - p1.y) > 0.5 && Math.abs(p2.y - p1.y) <= 14;
		const hIn = (p1.x - p0.x) * (p3.x - p2.x) > 0 && Math.abs(p1.x - p0.x) >= 12;
		const vStub = Math.abs(p3.x - p2.x) < 0.5 && Math.abs(p3.y - p2.y) <= 24;
		const hJog = Math.abs(p2.y - p1.y) < 0.5 && Math.abs(p2.x - p1.x) > 0.5 && Math.abs(p2.x - p1.x) <= 14;
		const vIn = (p1.y - p0.y) * (p3.y - p2.y) > 0 && Math.abs(p1.y - p0.y) >= 12;
		if ((hStub && vJog && hIn) || (vStub && hJog && vIn)) {
			pts = [...pts.slice(0, n - 3), p2, p3];
		}
	}

	return stripCollinear(pts);
}

/**
 * Draws a clean, C1-continuous smooth curve from ELK POLYLINE waypoints using
 * capped quadratic corner rounding. Unlike ELK's SPLINES + INCLUDE_CHILDREN mode
 * (which mixes orthogonal corners and Bezier handles into one flat array), every
 * waypoint here is a true route corner so curves never kink, loop, or overshoot.
 */
export function smoothEdgePath(points: readonly Point[], radius = 24): string {
	return roundedPath(cleanEdgePoints(points), radius);
}

/** The point at arc-length `length` along `smoothEdgePath(points, radius)`. */
export function smoothEdgePoint(points: readonly Point[], length: number, radius = 24, steps = 12): Point {
	const pts = cleanEdgePoints(points);
	if (!pts.length) return { x: 0, y: 0 };
	if (pts.length === 1) return pts[0]!;
	let here = pts[0]!;
	let left = length;
	const walk = (to: Point): Point | null => {
		const step = Math.hypot(to.x - here.x, to.y - here.y);
		if (step >= left && step > 0) return { x: here.x + ((to.x - here.x) * left) / step, y: here.y + ((to.y - here.y) * left) / step };
		left -= step;
		here = to;
		return null;
	};
	for (let i = 1; i < pts.length - 1; i++) {
		const [before, corner, after] = [pts[i - 1]!, pts[i]!, pts[i + 1]!];
		const into = Math.hypot(corner.x - before.x, corner.y - before.y);
		const out = Math.hypot(after.x - corner.x, after.y - corner.y);
		const r = Math.min(radius, into / 2, out / 2);
		if (!(r > 0.5)) {
			const hit = walk(corner);
			if (hit) return hit;
			continue;
		}
		const start = { x: corner.x + ((before.x - corner.x) * r) / into, y: corner.y + ((before.y - corner.y) * r) / into };
		const end = { x: corner.x + ((after.x - corner.x) * r) / out, y: corner.y + ((after.y - corner.y) * r) / out };
		const pre = walk(start);
		if (pre) return pre;
		for (let k = 1; k <= steps; k++) {
			const t = k / steps;
			const u = 1 - t;
			const hit = walk({
				x: u * u * start.x + 2 * u * t * corner.x + t * t * end.x,
				y: u * u * start.y + 2 * u * t * corner.y + t * t * end.y,
			});
			if (hit) return hit;
		}
	}
	const tail = walk(pts[pts.length - 1]!);
	return tail ?? here;
}

/** Approximate total arc-length of `cleanEdgePoints(points)`. */
export function edgeArcLength(points: readonly Point[]): number {
	const pts = cleanEdgePoints(points);
	let total = 0;
	for (let i = 1; i < pts.length; i++) {
		total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
	}
	return total;
}

function rectOverlapArea(a: Rect, b: Rect, pad = 0): number {
	const ox = Math.min(a.x + a.width + pad, b.x + b.width + pad) - Math.max(a.x, b.x);
	const oy = Math.min(a.y + a.height + pad, b.y + b.height + pad) - Math.max(a.y, b.y);
	return ox > 0 && oy > 0 ? ox * oy : 0;
}

/**
 * Picks a non-overlapping pill rectangle `{ x, y, width, height }` along `points`
 * starting near `startAt`, searching fine 4px candidate offsets across the full safe
 * span `[minDist, maxDist]` ordered by proximity to `startAt`. If no padded slot fits,
 * relaxes padding cleanly and falls back to minimum overlap area rather than snapping
 * directly onto an earlier pill (`C3-BG-P2-01`).
 */
export function placeEdgeBadge(
	points: readonly Point[],
	width: number,
	height: number,
	placed: readonly Rect[],
	startAt = 30,
	pad = 3,
): Rect | undefined {
	if (points.length < 2) return undefined;
	const total = edgeArcLength(points);
	const margin = Math.max(12, width / 2 + 4);
	const minDist = Math.min(total / 2, margin);
	const maxDist = Math.max(minDist, total - margin);
	const clampedStart = Math.max(minDist, Math.min(maxDist, startAt));

	// Build fine candidate distances across [minDist, maxDist] ordered by closeness to startAt.
	const distSet = new Set<number>([clampedStart, minDist, maxDist, total / 2]);
	for (let d = minDist; d <= maxDist; d += 4) distSet.add(Math.round(d * 10) / 10);
	const candidates = [...distSet]
		.filter((d) => d >= minDist - 0.01 && d <= maxDist + 0.01)
		.sort((a, b) => Math.abs(a - clampedStart) - Math.abs(b - clampedStart) || a - b)
		.map((d) => {
			const p = smoothEdgePoint(points, d);
			return { x: p.x - width / 2, y: p.y - height / 2, width, height };
		});

	const collides = (r: Rect, p: number) =>
		placed.some(
			(o) => r.x < o.x + o.width + p && r.x + r.width + p > o.x && r.y < o.y + o.height + p && r.y + r.height + p > o.y,
		);

	for (const tryPad of pad > 1 ? [pad, 1, 0] : pad > 0 ? [pad, 0] : [0]) {
		for (const rect of candidates) {
			if (!collides(rect, tryPad)) return rect;
		}
	}

	// Dense short-edge fallback: choose candidate with minimum total overlap area.
	let best = candidates[0]!;
	let bestArea = Infinity;
	for (const rect of candidates) {
		const area = placed.reduce((sum, o) => sum + rectOverlapArea(rect, o, 0), 0);
		if (area < bestArea) {
			bestArea = area;
			best = rect;
		}
	}
	return best;
}

/**
 * Places badges for a batch of edges by scheduling shortest edges first so long edges
 * yield tight port-exit real estate to short parallel edges (`C3-BG-P2-01`).
 */
export function placeEdgeBadges(
	edges: readonly { points: readonly Point[]; width: number; height: number }[],
	startAt = 30,
	pad = 3,
): (Rect | undefined)[] {
	const results: (Rect | undefined)[] = new Array(edges.length).fill(undefined);
	const order = edges
		.map((e, index) => ({ index, len: e.points.length >= 2 ? edgeArcLength(e.points) : Infinity }))
		.sort((a, b) => a.len - b.len || a.index - b.index);
	const placed: Rect[] = [];
	for (const { index } of order) {
		const item = edges[index]!;
		if (item.points.length < 2) continue;
		const rect = placeEdgeBadge(item.points, item.width, item.height, placed, startAt, pad);
		results[index] = rect;
		if (rect) placed.push(rect);
	}
	return results;
}

// --- the map of a picture larger than its view -------------------------------------

/** The part of the content a view shows, in the content's own units. */
export function seen(view: View, box: Size): Rect {
	return { x: -view.x / view.scale, y: -view.y / view.scale, width: box.width / view.scale, height: box.height / view.scale };
}

/** The view, at the scale it has, with a point of the content in its middle. */
export function centredOn(view: View, point: Point, box: Size): View {
	return { ...view, x: box.width / 2 - point.x * view.scale, y: box.height / 2 - point.y * view.scale };
}

/** Whether some of the content is out of sight: only then is a map of it worth its room. */
export function outOfSight(content: Size, view: View, box: Size, slack = 1): boolean {
	const part = seen(view, box);
	return part.x > slack || part.y > slack || part.x + part.width < content.width - slack || part.y + part.height < content.height - slack;
}

/** The scale at which the content fits a map of at most this size. */
export const mapScale = (content: Size, max: Size) => Math.min(max.width / (content.width || 1), max.height / (content.height || 1));

/** How much of a picture a view shows when it is fitted: 1 when all of it fits at full size, less as it must shrink. */
export function fitShare(content: Size, box: Size, margin = 20): number {
	if (!(content.width > 0) || !(content.height > 0)) return 1;
	return Math.max(0, Math.min(1, (box.width - 2 * margin) / content.width, (box.height - 2 * margin) / content.height));
}

/** A name for a picture's file, from what the picture is of: letters, digits, dots and hyphens, and ".svg". */
export const pictureName = (of: string) => `${of.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "picture"}.svg`;

/** The map's largest size, and the share of the view it may take: in a narrow view it is smaller, not in the way. */
const MAP_MAX: Size = { width: 200, height: 140 };
const MAP_SHARE = { width: 0.24, height: 0.3 };
/** How far the map stands from the view's corner. */
export const MAP_INSET = 8;

/** The scale the map draws the picture at, in a view of this size. */
export const mapScaleIn = (content: Size, box: Size) => mapScale(content, { width: Math.min(MAP_MAX.width, box.width * MAP_SHARE.width), height: Math.min(MAP_MAX.height, box.height * MAP_SHARE.height) });

/** Where the map sits in the view, in the view's own pixels: its bottom right corner. */
export function mapArea(content: Size, box: Size): Rect {
	const k = mapScaleIn(content, box);
	const [width, height] = [Math.ceil(content.width * k), Math.ceil(content.height * k)];
	return { x: box.width - MAP_INSET - width, y: box.height - MAP_INSET - height, width, height };
}

/**
 * The view moved, as little as it takes, so that a rectangle of the content is
 * not under `avoid` (a part of the view something else is drawn over). It is
 * moved up if that keeps its top in sight, or else to the left if that keeps
 * its left edge in sight; when neither does, the view is left as it is.
 */
export function clearOf(view: View, rect: Rect, avoid: Rect, margin = 12): View {
	const left = rect.x * view.scale + view.x;
	const top = rect.y * view.scale + view.y;
	const [right, bottom] = [left + rect.width * view.scale, top + rect.height * view.scale];
	if (right <= avoid.x || left >= avoid.x + avoid.width || bottom <= avoid.y || top >= avoid.y + avoid.height) return view;
	const up = bottom - avoid.y + margin;
	if (top - up >= margin) return { ...view, y: view.y - up };
	const across = right - avoid.x + margin;
	if (left - across >= margin) return { ...view, x: view.x - across };
	return view;
}

// --- names over a picture seen from far off ------------------------------------------------

/** A name to put over a picture: the room it would take, how much it matters, and what it names. */
export type Label<T> = Rect & { weight: number; item: T };

/**
 * The labels that can all be shown with none lying over another, as a map
 * shows its names: the weightiest first, each kept if it is clear, by `gap`,
 * of every one kept before it. The rest wait for a closer look.
 */
export function clearLabels<T>(labels: readonly Label<T>[], gap = 0): Label<T>[] {
	const kept: Label<T>[] = [];
	const apart = (a: Rect, b: Rect) => a.x + a.width + gap <= b.x || b.x + b.width + gap <= a.x || a.y + a.height + gap <= b.y || b.y + b.height + gap <= a.y;
	// A sort that keeps the order given between equals, so the same picture always shows the same names.
	for (const label of [...labels].sort((a, b) => b.weight - a.weight)) if (kept.every((other) => apart(label, other))) kept.push(label);
	return kept;
}
