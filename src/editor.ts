'use strict';
// The editor beside the guide. build.mjs type-checks this file, compiles it into index.html,
// and copies the declarations each chapter names into that chapter's code blocks.

// Chapter numbers double as feature flags: concept n is "on" once you have reached chapter n.
const F = { model: 1, bezier: 2, viewport: 3, hit: 4, drag: 5, create: 6, undo: 7, transform: 8, stroke: 9, width: 10, tension: 11, preview: 12, map: 13 } as const;
const LAST = F.map;
// Where the furthest unlocked chapter is remembered. Named for this guide: GitHub Pages serves all of a user's
// sites from one origin, so they share one localStorage.
const LEVEL_KEY = 'vector-editor-tutorial:level';

// ── geometry vocabulary ─────────────────────────────────────────────
/** A place on the canvas. */
type Point = { x: number; y: number };
/** A movement: an offset, a direction, a size, or any other pair of x and y amounts. Same shape as a Point, different meaning. */
type Vec = { x: number; y: number };
/** An upright box, from its top-left corner to its bottom-right corner. */
type Rect = { min: Point; max: Point };

/** Make a Point or a Vec from its two numbers. */
const V = (x: number, y: number) => ({ x, y });
/** Start at p and move by v. */
const add = (p: Point, v: Vec): Point => V(p.x + v.x, p.y + v.y);
/** Two movements, one after the other. */
const addVec = (a: Vec, b: Vec): Vec => V(a.x + b.x, a.y + b.y);
/** The movement that takes you from `from` to `to`. */
const offset = (from: Point, to: Point): Vec => V(to.x - from.x, to.y - from.y);
/** The same movement, k times as far. */
const scale = (v: Vec, k: number): Vec => V(v.x * k, v.y * k);
/** Stretch x and y by different amounts. */
const scaleXY = (v: Vec, factor: Vec): Vec => V(v.x * factor.x, v.y * factor.y);
const lengthOf = (v: Vec) => Math.hypot(v.x, v.y);
const distance = (a: Point, b: Point) => lengthOf(offset(a, b));
/** Same direction, length 1. */
const unit = (v: Vec): Vec => (lengthOf(v) > 1e-12 ? scale(v, 1 / lengthOf(v)) : V(0, 0)); // 1e-12: so tiny it counts as zero
/** How far v reaches in the direction `dir` (negative if it points the other way).
 *  Add up how much v and dir agree in x and in y, then divide by dir's length so only its direction counts. */
const along = (v: Vec, dir: Vec) => (v.x * dir.x + v.y * dir.y) / (lengthOf(dir) || 1); // no direction: 0
/** The point a fraction t of the way from a to b: t = 0 is a, t = 1 is b, t = 0.5 is halfway. */
const between = (a: Point, b: Point, t: number): Point => add(a, scale(offset(a, b), t));
/** Build a vector from a formula that is the same for x and for y. */
const perAxis = (fn: (axis: 'x' | 'y') => number): Vec => V(fn('x'), fn('y'));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v)); // keep v between lo and hi
const round2 = (n: number) => +n.toFixed(2);
const svgXY = (p: Point) => `${round2(p.x)} ${round2(p.y)}`;

// ── 1. document model ───────────────────────────────────────────────
type Side = 'left' | 'right';

/** One point the path passes through, plus everything that shapes the path around it. */
type PathNode = {
  at: Point;                    // where the path passes through
  in: Vec;                      // handle toward the previous node, as an offset from `at`
  out: Vec;                     // handle toward the next node
  smooth: boolean;              // keep `in` and `out` in line, so the path has no kink here
  width: { left: number; right: number }; // stroke width on each side of the path
};
/** A closed path: the last node connects back to the first. */
type Shape = { id: string; nodes: PathNode[] };
/** Everything that gets saved, and everything undo can restore. */
type Doc = { shapes: Shape[] };

const CIRCLE_HANDLE = 0.5523; // handle length, as a fraction of the radius, that makes 4 curves look like a circle
let nextId = 1;

function ellipse(center: Point, radius: Vec, width = 30): Shape {
  const handle = scale(radius, CIRCLE_HANDLE);
  // A smooth node: the incoming handle is the outgoing one reversed.
  const node = (at: Point, out: Vec): PathNode =>
    ({ at, in: scale(out, -1), out, smooth: true, width: { left: width, right: width } });
  return {
    id: 's' + nextId++,
    nodes: [ // clockwise on screen, each `out` handle pointing the way the path travels
      node(add(center, V(0, -radius.y)), V(handle.x, 0)),   // top, heading right
      node(add(center, V(radius.x, 0)), V(0, handle.y)),    // right, heading down
      node(add(center, V(0, radius.y)), V(-handle.x, 0)),   // bottom, heading left
      node(add(center, V(-radius.x, 0)), V(0, -handle.y)),  // left, heading up
    ],
  };
}

/** One curve: start node, its out-handle, the next node's in-handle, next node. All four are absolute positions. */
type Segment = [Point, Point, Point, Point];

function segments(shape: Shape): Segment[] {
  const nodes = shape.nodes;
  return nodes.map((a, i) => {
    const b = nodes[(i + 1) % nodes.length]; // % wraps around: after the last node comes the first
    return [a.at, add(a.at, a.out), add(b.at, b.in), b.at];
  });
}

function pathD(shape: Shape) {
  // SVG path data: M = move to the first node, C = a curve (handle, handle, end), Z = close.
  let d = `M${svgXY(shape.nodes[0].at)}`;
  for (const [, h1, h2, end] of segments(shape)) { // [, …] skips the start point: we're already there
    d += `C${svgXY(h1)} ${svgXY(h2)} ${svgXY(end)}`;
  }
  return d + 'Z';
}

type Tool = 'edit' | 'ellipse';
const startingDoc = (): Doc => ({ shapes: [ellipse(V(0, 0), V(150, 150))] }); // the circle every visit starts with
const state = {
  doc: startingDoc(),                                         // the document: the only thing that is saved/undone
  past: [] as string[], future: [] as string[],               // history (chapter 7)
  cam: { center: V(0, 0), zoom: 1 } as Camera,                // view state from here down: never saved, never undone
  tool: 'edit' as Tool,
  selected: null as string | null,
  hover: null as Hit | null,
  preview: false, showSamples: false,
  sliderT: 0.35, reading: 0,
  level: clamp(+(localStorage.getItem(LEVEL_KEY) ?? 0) || 0, 0, LAST),
  override: null as number | null,                            // "compare without this" lowers the effective level
};
const on = (feature: number) => feature <= (state.override ?? state.level);
const previewing = () => on(F.preview) && state.preview;
const selectedShape = () => state.doc.shapes.find((s) => s.id === state.selected);

// ── 2. Bézier curves ────────────────────────────────────────────────
function construction([p0, p1, p2, p3]: Segment, t: number) {
  // Go the same fraction t along each line, three times over.
  const a = between(p0, p1, t), b = between(p1, p2, t), c = between(p2, p3, t); // one point along each of the three lines between the four points
  const d = between(a, b, t), e = between(b, c, t);                            // one point along each of the two lines joining those
  return { a, b, c, d, e, point: between(d, e, t) };                           // one point along the last line: that's on the curve
}

function pointOnCurve(segment: Segment, t: number): Point {
  return construction(segment, t).point;
}

function directionAt(segment: Segment, t: number): Vec {
  // The last line of the construction, d → e, just touches the curve: it points the way the curve is heading.
  const { d, e } = construction(segment, t);
  const dir = offset(d, e);
  return lengthOf(dir) > 1e-12 ? dir : offset(segment[0], segment[3]); // 1e-12 counts as zero: a zero-length handle, so use the straight line instead
}

/** The normal: straight out sideways from the curve, at 90° to the direction of travel. With y pointing down, this is the left side. */
function normalAt(segment: Segment, t: number): Vec {
  const d = unit(directionAt(segment, t));
  return V(d.y, -d.x); // turn a quarter turn
}

// ── 3. camera ───────────────────────────────────────────────────────
/** Which world point is at the middle of the canvas, and how many screen pixels one world unit takes up. */
type Camera = { center: Point; zoom: number };
let viewSize: Vec = V(800, 600); // the canvas, in screen pixels
const viewMiddle = (): Point => scale(viewSize, 0.5); // the canvas's top-left is (0, 0), so half its size is its middle
const camera = (): Camera => (on(F.viewport) ? state.cam : { center: V(0, 0), zoom: 1 });

function toScreen(world: Point): Point {
  const cam = camera();
  // How far from the camera's center, in world units → times zoom = in pixels → measured from the canvas middle.
  return add(viewMiddle(), scale(offset(cam.center, world), cam.zoom));
}

function toWorld(screen: Point): Point {
  const cam = camera(); // the same steps, undone in reverse order
  return add(cam.center, scale(offset(viewMiddle(), screen), 1 / cam.zoom));
}

function zoomAt(screen: Point, factor: number) {
  const before = toWorld(screen);
  state.cam.zoom = clamp(state.cam.zoom * factor, 0.1, 20);
  const after = toWorld(screen);
  // Move the camera so the world point that was under the cursor is back under it.
  state.cam.center = add(state.cam.center, offset(after, before));
}

// ── 9/10. stroke expansion ──────────────────────────────────────────
const SAMPLES_PER_CURVE = 24;
/** 0 → 0 and 1 → 1 like t itself, but starting and ending gently, so width changes have no sudden corners. */
const ease = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t; // between(), for plain numbers

function outline(shape: Shape) {
  const left: Point[] = [], right: Point[] = [];
  const nodes = on(F.width) ? shape.nodes : averaged(shape.nodes);
  segments(shape).forEach((segment, i) => {
    const from = nodes[i].width, to = nodes[(i + 1) % nodes.length].width;
    for (let k = 0; k < SAMPLES_PER_CURVE; k++) {
      const t = k / SAMPLES_PER_CURVE, p = pointOnCurve(segment, t), normal = normalAt(segment, t), blend = ease(t);
      left.push(add(p, scale(normal, mix(from.left, to.left, blend))));      // widths blend from node to node
      right.push(add(p, scale(normal, -mix(from.right, to.right, blend))));  // the right side is the opposite way
    }
  });
  return { left, right };
}

function averaged(nodes: PathNode[]): Pick<PathNode, 'width'>[] {
  // Guide-only: before chapter 10, every node draws with the shape's average width.
  const avg = (side: Side) => nodes.reduce((sum, n) => sum + n.width[side], 0) / nodes.length;
  return nodes.map(() => ({ width: { left: avg('left'), right: avg('right') } }));
}

function outlineD(shape: Shape) {
  const { left, right } = outline(shape);
  const polygon = (pts: Point[]) => 'M' + pts.map(svgXY).join('L') + 'Z'; // L = straight line to
  return polygon(left) + polygon(right.reverse()); // inner contour reversed → opposite winding → a hole
}

const centerlinePoints = (shape: Shape) => segments(shape).flatMap((seg) => Array.from({ length: 16 }, (_, k) => pointOnCurve(seg, k / 16)));

function shapePoints(shape: Shape) {
  if (on(F.stroke)) { const o = outline(shape); return o.left.concat(o.right); }
  return centerlinePoints(shape);
}

function bounds(points: Point[]): Rect {
  return { min: perAxis((axis) => Math.min(...points.map((p) => p[axis]))),
           max: perAxis((axis) => Math.max(...points.map((p) => p[axis]))) };
}
const sizeOf = (r: Rect): Vec => offset(r.min, r.max);
const middleOf = (r: Rect): Point => between(r.min, r.max, 0.5);
const grow = (r: Rect, by: number): Rect => ({ min: add(r.min, V(-by, -by)), max: add(r.max, V(by, by)) });

function nodeNormal(shape: Shape, i: number): Vec {
  // The average of the curve's normal just before and just after the node: the "rail" a width handle slides on.
  const segs = segments(shape), n = segs.length;
  return unit(addVec(normalAt(segs[(i - 1 + n) % n], 1), normalAt(segs[i], 0))); // + n: before node 0 comes the last one, not -1
}
// ponytail: at a sharp corner the averaged normal and the two segment normals disagree, so the outline
// has a notch there. Real tools add miter/round joins; add them if corners matter.

// ── 11. derived control: tension ────────────────────────────────────
function linesMeet(p: Point, pDir: Vec, q: Point, qDir: Vec) {
  // Solve p + s·pDir = q + u·qDir. `cross` is 0 when two directions are parallel (the lines never meet).
  const cross = (a: Vec, b: Vec) => a.x * b.y - a.y * b.x;
  const den = cross(pDir, qDir), w = offset(p, q);
  if (Math.abs(den) < 1e-9) return null;
  const s = cross(w, qDir) / den, u = cross(w, pDir) / den;
  return { s, u, point: add(p, scale(pDir, s)) };
}

function tensionCorner([p0, p1, p2, p3]: Segment): Point | null {
  // Extend both handles into lines and find where they cross.
  const meet = linesMeet(p0, offset(p0, p1), p3, offset(p3, p2));
  // s and u say how far along each handle's direction the corner is, from its node (1 = at the handle's tip).
  // Only a corner in front of both handles (both positive) counts.
  return meet && meet.s > 0 && meet.u > 0 ? meet.point : null;
}

/** How far each handle reaches toward the corner: 0 = no handle, 1 = all the way. */
const tensionOf = (seg: Segment) => { const c = tensionCorner(seg); return c ? distance(seg[0], seg[1]) / distance(seg[0], c) : 0; };

function tensionRail(segment: Segment) {
  // Only called for segments that have a corner (handlesOf checks).
  const [p0, p1, p2, p3] = segment, corner = tensionCorner(segment)!; // `!`: "trust me, not null"
  const mid = between(p0, p3, 0.5);                       // halfway between the two nodes
  const rail = offset(mid, pointOnCurve(segment, 0.5));   // from there to the curve's midpoint
  const startTension = distance(p0, p1) / distance(p0, corner), endTension = distance(p3, p2) / distance(p3, corner);
  const most = Math.max(startTension, endTension), least = Math.min(startTension, endTension);
  // Scaling both handles by k moves the curve's midpoint to mid + k·rail. minK/maxK keep both
  // tensions between 0.05 and 1.4, but always allow k = 1 (no change).
  return { mid, rail,
           kAtCorner: 1 / most,   // only used to draw the dashed rail out to where tension reaches 1
           minK: Math.min(1, 0.05 / least), maxK: Math.max(1, 1.4 / most) };
}

function setTension(shape: Shape, i: number, moved: Vec) {
  const { rail, minK, maxK } = tensionRail(segments(shape)[i]);
  // k = 1 plus how many rail-lengths the pointer has moved along the rail
  const k = clamp(1 + along(moved, rail) / lengthOf(rail), minK, maxK);
  const a = shape.nodes[i], b = shape.nodes[(i + 1) % shape.nodes.length];
  a.out = scale(a.out, k);                                 // same directions, same ratio, new lengths
  b.in = scale(b.in, k);
}

// ── 4. hit testing ──────────────────────────────────────────────────
const GRAB_RADIUS = 8; // pixels, measured on SCREEN so grabbing is equally easy at any zoom
const pathCtx = document.createElement('canvas').getContext('2d')!;

/** Something grabbable on the selected shape. `kind` says which, and which other fields exist. */
type Handle =
  | { kind: 'node' | 'in' | 'out' | 'tension'; i: number; at: Point }  // i: the node (for tension: the segment)
  | { kind: 'width'; i: number; side: Side; at: Point }
  | ResizeHandle;
/** One of the 8 squares on the box. dir says which: (1, 0) = right edge, (1, 1) = bottom-right corner. */
type ResizeHandle = {
  kind: 'resize';
  dir: Vec;
  drawnBox: Rect;       // the dashed box, drawn around the stroke
  centerlineBox: Rect;  // the box around the centerline, which scaling measures
  at: Point;
};
/** The nearest point on a shape's path. */
type CurvePoint = {
  dist: number;   // how far from the pointer, in world units
  seg: number;    // which segment
  t: number;      // where along that segment (0 = start, 1 = end)
  point: Point;
};
/** The answer to "what is under the pointer?" */
type Hit =
  | (Handle & { shape: Shape })
  | ({ kind: 'curve'; shape: Shape } & CurvePoint)
  | { kind: 'body'; shape: Shape };

function handlesOf(shape: Shape): Handle[] {
  // Everything grabbable on a selected shape, in priority order. The overlay draws exactly this list.
  const hs: Handle[] = [];
  shape.nodes.forEach((n, i) => hs.push({ kind: 'node', i, at: n.at }));
  shape.nodes.forEach((n, i) => hs.push({ kind: 'out', i, at: add(n.at, n.out) }, { kind: 'in', i, at: add(n.at, n.in) }));
  if (on(F.tension)) segments(shape).forEach((seg, i) => {
    if (tensionCorner(seg)) hs.push({ kind: 'tension', i, at: pointOnCurve(seg, 0.5) });
  });
  if (on(F.width)) shape.nodes.forEach((n, i) => {
    const rail = nodeNormal(shape, i);
    hs.push({ kind: 'width', i, side: 'left', at: add(n.at, scale(rail, n.width.left)) },
            { kind: 'width', i, side: 'right', at: add(n.at, scale(rail, -n.width.right)) });
  });
  if (on(F.transform)) {
    const drawnBox = grow(bounds(shapePoints(shape)), 10 / camera().zoom); // drawn around the outline
    const centerlineBox = bounds(centerlinePoints(shape));                 // what scaling measures
    const middle = middleOf(drawnBox), half = scale(sizeOf(drawnBox), 0.5);
    for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]]) {
      const dir = V(dx, dy);
      hs.push({ kind: 'resize', dir, drawnBox, centerlineBox, at: add(middle, scaleXY(dir, half)) });
    }
  }
  return hs;
}

function hitTest(screen: Point, radius = GRAB_RADIUS): Hit | null {
  const shape = selectedShape();
  if (shape) {                                              // handles of the selected shape first
    let best: Handle | null = null, bestDist = radius;
    for (const h of handlesOf(shape)) {
      const d = distance(toScreen(h.at), screen);
      if (d < bestDist) { best = h; bestDist = d; }          // strict "<": earlier entries win ties
    }
    if (best) return { ...best, shape };
  }
  const p = toWorld(screen);
  for (const s of [...state.doc.shapes].reverse()) {        // topmost shape first
    const near = nearestOnPath(s, p);                       // then each shape's path…
    if (near.dist * camera().zoom < radius) return { kind: 'curve', shape: s, ...near };
    const d = on(F.stroke) ? outlineD(s) : pathD(s);        // …then inside its fill
    if (pathCtx.isPointInPath(new Path2D(d), p.x, p.y)) return { kind: 'body', shape: s };
  }
  return null;
}

function nearestOnPath(shape: Shape, p: Point): CurvePoint {
  let best: CurvePoint = { dist: Infinity, seg: 0, t: 0, point: p };
  segments(shape).forEach((seg, i) => {
    let bestT = 0, bestD = Infinity;
    for (let k = 0; k <= 32; k++) {                         // coarse: try 33 evenly spaced points
      const d = distance(pointOnCurve(seg, k / 32), p);
      if (d < bestD) { bestD = d; bestT = k / 32; }
    }
    for (let step = 1 / 64; step > 1e-4; step /= 2) {       // fine: try a little either side, halving the step
      for (const t of [bestT - step, bestT + step]) {
        if (t < 0 || t > 1) continue;
        const d = distance(pointOnCurve(seg, t), p);
        if (d < bestD) { bestD = d; bestT = t; }
      }
    }
    if (bestD < best.dist) best = { dist: bestD, seg: i, t: bestT, point: pointOnCurve(seg, bestT) };
  });
  return best;
}

// ── 5/6/8/10/11. tools & gestures ───────────────────────────────────
/** What a drag is changing: one handle, or (for 'move') the whole shape. */
type DragTarget = (Handle & { shape: Shape }) | { kind: 'move'; shape: Shape };
/** What a pointerdown turns into. It receives the moves and the release, then is thrown away. */
type Gesture = {         // a `?` field is optional: some gestures leave it out
  target?: DragTarget;   // what's being dragged, so it stays highlighted
  cursor?: string;
  move(screen: Point, e: PointerEvent): void;
  up?(): void;           // released: keep the result
  cancel?(): void;       // interrupted (e.g. the browser took over the touch): undo it
};

let gesture: Gesture | null = null, spaceDown = false, overStage = false;
const grabRadiusFor = (e: MouseEvent) => (e instanceof PointerEvent && e.pointerType === 'touch' ? 20 : GRAB_RADIUS); // fingers are fat

function startGesture(screen: Point, e: PointerEvent): Gesture | null {
  // The active tool decides what a pointerdown means by returning a gesture (or nothing).
  const pan = on(F.viewport) ? panGesture(screen) : null;
  if (e.button === 1 || spaceDown || previewing()) return pan; // middle button or Space held: pan (in preview, dragging only pans)
  if (on(F.create) && state.tool === 'ellipse') return ellipseGesture(screen);

  const canHit = on(F.hit) && !previewing();               // in preview nothing is grabbable
  const hit = canHit ? hitTest(screen, grabRadiusFor(e)) : null;
  if (!hit) {                                               // empty canvas: deselect, then pan
    if (canHit) state.selected = null;
    return pan;
  }
  state.selected = hit.shape.id;
  if (!on(F.drag)) return null;                             // before chapter 5: clicking only selects
  if (hit.kind === 'body' || hit.kind === 'curve') {
    return on(F.transform) ? editGesture({ kind: 'move', shape: hit.shape }, screen) : null;
  }
  return editGesture(hit, screen);
}

function editGesture(target: DragTarget, screen: Point): Gesture {
  const shape = target.shape;
  const start = structuredClone(shape.nodes);              // the state at drag start
  const from = toWorld(screen);
  const before = snapshot();                                // for the undo transaction (chapter 7)
  return {
    target,
    move(now, e) {
      shape.nodes = structuredClone(start);                // always recompute from the start state…
      applyDrag(target, offset(from, toWorld(now)), e);    // …plus the TOTAL pointer movement
    },
    up() { commit(before); },
    cancel() { shape.nodes = start; },                     // put the copy back
  };
}

function applyDrag(target: DragTarget, moved: Vec, e: PointerEvent) {
  // Checking `kind` tells TypeScript which variant `target` is, so each case can only use fields that exist.
  const s = target.shape;
  // A handle goes where it started plus the movement, not to the pointer itself: you rarely grab its exact center.
  switch (target.kind) {
    case 'node': { const n = s.nodes[target.i]; n.at = add(n.at, moved); break; }
    case 'move': for (const n of s.nodes) n.at = add(n.at, moved); break;
    case 'in': case 'out': moveHandle(s.nodes[target.i], target.kind, add(target.at, moved), e.altKey); break;
    case 'resize': scaleShape(s, target, moved, e.shiftKey); break;
    case 'tension': setTension(s, target.i, moved); break;
    case 'width': setWidth(s.nodes[target.i], nodeNormal(s, target.i), target.side, add(target.at, moved), e.altKey); break;
    default: target satisfies never;                        // a new kind of handle won't compile until it's handled here
  }
}

function moveHandle(node: PathNode, which: 'in' | 'out', p: Point, breakSmooth: boolean) {
  const other = which === 'out' ? 'in' : 'out';
  node[which] = offset(node.at, p);                         // handles are stored as offsets from their node
  if (breakSmooth) node.smooth = false;
  if (node.smooth && lengthOf(node[which]) > 1e-12) {    // (a handle dragged onto its node has no direction to mirror)
    // keep the opposite handle pointing exactly the other way (no kink), but keep its own length
    node[other] = scale(unit(node[which]), -lengthOf(node[other]));
  }
}

function setWidth(node: PathNode, rail: Vec, side: Side, p: Point, oneSide: boolean) {
  // The pointer can be anywhere; only its distance along the rail counts (the right side counts the other way).
  const w = Math.max(1, along(offset(node.at, p), rail) * (side === 'left' ? 1 : -1));
  const other: Side = side === 'left' ? 'right' : 'left';
  if (!oneSide) node.width[other] = Math.max(1, node.width[other] + (w - node.width[side])); // both sides by the same amount
  node.width[side] = w;
}

function ellipseGesture(screen: Point): Gesture {
  const from = toWorld(screen), before = snapshot(), selectedBefore = state.selected;
  let shape: Shape | null = null, flat = false;
  const cancel = () => {                                  // remove the half-drawn shape, reselect what was selected
    if (shape) state.doc.shapes = state.doc.shapes.filter((s) => s !== shape);
    state.selected = selectedBefore;
  };
  return {
    move(now, e) {
      let drag = offset(from, toWorld(now));
      if (e.shiftKey) {                                     // Shift: a circle
        const m = Math.max(Math.abs(drag.x), Math.abs(drag.y));
        drag = perAxis((axis) => (Math.sign(drag[axis]) || 1) * m); // sign of 0 is 0: treat it as +
      }
      const size = perAxis((axis) => Math.abs(drag[axis]));
      flat = Math.min(size.x, size.y) * camera().zoom < 2;  // under 2 pixels tall or wide: a line, not an ellipse
      const [center, radius] = e.altKey                     // Alt: drag out from the center
        ? [from, size]
        : [add(from, scale(drag, 0.5)), scale(size, 0.5)];
      if (!shape) {
        if (distance(now, toScreen(from)) < 4) return;      // ignore tiny accidental drags
        shape = ellipse(center, radius);
        state.doc.shapes.push(shape);
        state.selected = shape.id;
      }
      shape.nodes = ellipse(center, radius).nodes;
    },
    up() {
      if (!shape) return;
      if (flat) return cancel();                             // don't keep a shape with no height (or width)
      commit(before);
      state.tool = 'edit';                                  // like most editors: back to editing
    },
    cancel,
  };
}

function panGesture(screen: Point): Gesture {
  const start = state.cam.center, zoom = state.cam.zoom;
  return {
    cursor: 'grabbing',
    move(now) {
      // drag the world right → the camera looks further left
      state.cam.center = add(start, scale(offset(screen, now), -1 / zoom));
    },
  };
}

function scaleShape(shape: Shape, handle: ResizeHandle, moved: Vec, uniform: boolean) {
  // centerlineBox is measured at drag start. The geometry scales; the stroke width doesn't.
  const { centerlineBox: box, dir } = handle;
  const size = perAxis((axis) => Math.max(sizeOf(box)[axis], 1e-6)); // 1e-6: tiny, just never 0 (we divide by it)
  const anchor = add(middleOf(box), scaleXY(dir, scale(size, -0.5))); // the opposite side stays put
  // How much to stretch along x and along y, so the dragged edge follows the pointer exactly.
  let factor = perAxis((axis) => 1 + (dir[axis] * moved[axis]) / size[axis]);
  if (uniform) {                                            // Shift: use one factor for both axes
    let u = Math.abs(factor.x) > Math.abs(factor.y) ? factor.x : factor.y; // corner: whichever factor is bigger
    if (dir.x === 0) u = factor.y;                          // top/bottom edge: only y was dragged
    if (dir.y === 0) u = factor.x;                          // left/right edge: only x was dragged
    factor = V(u, u);
  }
  const notFlat = (f: number) => (Math.abs(f) < 0.02 ? 0.02 * (Math.sign(f) || 1) : f); // keep the scale away from 0 (flipping is allowed)
  factor = perAxis((axis) => notFlat(factor[axis]));
  for (const n of shape.nodes) {
    n.at = add(anchor, scaleXY(offset(anchor, n.at), factor));    // positions: scale their distance from the anchor
    n.in = scaleXY(n.in, factor);                               // handles are offsets: just scale them
    n.out = scaleXY(n.out, factor);
  }
}

// ── 7. history ──────────────────────────────────────────────────────
const snapshot = () => JSON.stringify(state.doc);

function commit(before: string) {
  // Called once when a gesture ends: one user action = one undo step.
  if (before === snapshot()) return;                        // a click that changed nothing: no step
  state.past.push(before);
  state.future = [];                                        // a new action invalidates "redo"
}

function undo() {
  if (!state.past.length) return;
  state.future.push(snapshot());
  state.doc = JSON.parse(state.past.pop()!); // `!`: not empty, we just checked
}

function redo() {
  if (!state.future.length) return;
  state.past.push(snapshot());
  state.doc = JSON.parse(state.future.pop()!);
}

// ── 12. export ──────────────────────────────────────────────────────
function exportSVG() {
  const shapes = state.doc.shapes;
  const box = grow(bounds(shapes.flatMap((s) => { const o = outline(s); return o.left.concat(o.right); })), 20);
  const size = sizeOf(box), viewBox = [box.min.x, box.min.y, size.x, size.y].map(round2).join(' ');
  const paths = shapes.map((s) => `  <path d="${outlineD(s)}"/>`).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">\n${paths}\n</svg>\n`;
}

// ── rendering: render = f(state) ────────────────────────────────────
const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const svg = $<SVGSVGElement>('canvas'), content = $<SVGGElement>('content'), overlay = $<SVGGElement>('overlay');
const widthInput = $<HTMLInputElement>('width'), sliderT = $<HTMLInputElement>('dcT');
const C = { blue: '#3a6fd8', green: '#24b062', body: '#cdcfd3', line: '#8a8f98' };
let queued = false;
const render = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };

type Hovered = Hit | DragTarget | null | undefined;
const handleKey = (h: Handle | Hit | DragTarget) =>
  [h.kind, 'i' in h ? h.i : '', 'side' in h ? h.side : '', 'dir' in h ? svgXY(h.dir) : ''].join();
const sameHandle = (a: Handle, b: Hovered) => !!b && handleKey(a) === handleKey(b);
// Lesson-specific overlays follow the chapter you're reading, not how far you've unlocked.
const showConstruction = () => on(F.bezier) && (state.reading === F.bezier || document.activeElement === sliderT);
const showProbe = () => (state.reading >= F.hit && state.reading < F.stroke) || state.showSamples;

function draw() {
  queued = false;
  // Undo, delete and "start over" replace or remove shapes, and preview hides every handle:
  // drop a hover that points at something gone or invisible.
  if (state.hover && (previewing() || !state.doc.shapes.includes(state.hover.shape))) state.hover = null;
  const cam = camera(), shift = add(viewMiddle(), scale(cam.center, -cam.zoom));
  const m = `matrix(${cam.zoom} 0 0 ${cam.zoom} ${shift.x} ${shift.y})`;
  content.setAttribute('transform', m);                    // content layer: world space, one transform
  $('grid').setAttribute('patternTransform', m);
  $('gridPath').setAttribute('stroke-width', String(1 / cam.zoom));
  $('gridRect').style.display = on(F.viewport) && !previewing() ? '' : 'none';

  const preview = previewing();
  const sel = on(F.hit) ? state.selected : null;
  const hovered = gesture?.target ?? state.hover;
  content.innerHTML = !on(F.model) ? '' : state.doc.shapes.map((s) => {
    if (preview) return `<path d="${outlineD(s)}" fill="#141414"/>`;
    const active = s.id === sel || hovered?.shape === s && (hovered.kind === 'curve' || hovered.kind === 'body');
    const body = on(F.stroke) ? `<path d="${outlineD(s)}" fill="${C.body}"/>` : '';
    return body + `<path d="${pathD(s)}" fill="none" stroke="${active ? C.blue : C.line}"
      stroke-width="${hovered?.shape === s && hovered.kind === 'curve' ? 2 : 1}" vector-effect="non-scaling-stroke"/>`;
  }).join('');
  overlay.innerHTML = preview ? '' : overlaySVG(hovered); // chrome layer: screen space
  if (state.level >= F.viewport) drawCameraMap();          // chapter 3 is visible

  svg.style.cursor = cursorFor(hovered);
  drawUI();
}

const circle = (p: Point, r: number, attrs: string) => `<circle cx="${round2(p.x)}" cy="${round2(p.y)}" r="${r}" ${attrs}/>`;
const line = (a: Point, b: Point, attrs: string) => `<line x1="${round2(a.x)}" y1="${round2(a.y)}" x2="${round2(b.x)}" y2="${round2(b.y)}" ${attrs}/>`;
const square = (p: Point, r: number, attrs: string) => `<rect x="${round2(p.x - r)}" y="${round2(p.y - r)}" width="${2 * r}" height="${2 * r}" ${attrs}/>`;
const label = (p: Point, text: string) => `<text x="${round2(p.x)}" y="${round2(p.y)}" paint-order="stroke" stroke="#fbfbfc" stroke-width="3">${text}</text>`;
const polyline = (pts: Point[], attrs: string) => `<polyline points="${pts.map(svgXY).join(' ')}" fill="none" ${attrs}/>`;

function drawCameraMap() {
  // Chapter 3's live map. Its viewBox is in world units, so world points go in unchanged. It zooms itself out
  // to fit the canvas's view, the shapes and the world origin, so nothing important falls off the edge.
  const map = $<SVGSVGElement>('camMapSvg');
  const cam = camera(), seen = scale(viewSize, 1 / cam.zoom), corner = add(cam.center, scale(seen, -0.5));
  const fit = grow(bounds([V(0, 0), corner, add(corner, seen), ...state.doc.shapes.flatMap(centerlinePoints)]), 60);
  const size = sizeOf(fit), aspect = 1.5, w = Math.max(size.x, size.y * aspect), h = w / aspect;
  const min = add(middleOf(fit), V(-w / 2, -h / 2));
  map.setAttribute('viewBox', [min.x, min.y, w, h].map(round2).join(' '));
  const unit = w / (map.clientWidth || 600);           // world units per screen pixel on the map
  const px = 'vector-effect="non-scaling-stroke"', font = `font-family="system-ui, sans-serif" font-size="${round2(13 * unit)}"`;
  const label = (p: Point, text: string, color: string) => `<text x="${round2(p.x)}" y="${round2(p.y)}" ${font} fill="${color}">${text}</text>`;
  const out = [`<rect x="${round2(min.x)}" y="${round2(min.y)}" width="${round2(w)}" height="${round2(h)}" fill="url(#mapGrid)"/>`,
    `<path d="M${round2(min.x)} 0H${round2(min.x + w)}M0 ${round2(min.y)}V${round2(min.y + h)}" stroke="#c9cdd4" ${px}/>`,
    label(V(6 * unit, -6 * unit), 'world (0, 0)', '#6a707b')];
  out.push(...state.doc.shapes.map((s) => `<path d="${pathD(s)}" fill="none" stroke="${C.line}" stroke-width="1.5" ${px}/>`));
  out.push(`<rect x="${round2(corner.x)}" y="${round2(corner.y)}" width="${round2(seen.x)}" height="${round2(seen.y)}" fill="${C.blue}" fill-opacity=".06" stroke="${C.blue}" stroke-width="1.5" stroke-dasharray="6 4" ${px}/>`,
    circle(cam.center, round2(4 * unit), `fill="${C.blue}"`),
    label(add(cam.center, V(7 * unit, 16 * unit)), 'cam.center', C.blue),
    label(add(corner, V(6 * unit, 16 * unit)), 'what the canvas shows', C.blue));
  let text = `Zoom ${round2(cam.zoom)}×: the ${Math.round(viewSize.x)} × ${Math.round(viewSize.y)} pixel canvas shows ` +
    `${Math.round(seen.x)} × ${Math.round(seen.y)} world units around (${Math.round(cam.center.x)}, ${Math.round(cam.center.y)}).`;
  if (pointerScreen) {
    const p = toWorld(pointerScreen);
    out.push(circle(p, round2(5 * unit), `fill="${C.green}" stroke="#fff" stroke-width="2" ${px}`));
    text += ` Pointer: screen (${Math.round(pointerScreen.x)}, ${Math.round(pointerScreen.y)}) → world (${Math.round(p.x)}, ${Math.round(p.y)}).`;
  } else text += ' Move the pointer over the canvas to see its position in both systems.';
  $('camMap').innerHTML = out.join('');
  $('camMapText').textContent = text;
}

function overlaySVG(hovered: Hovered) {
  if (!on(F.model)) return `<text class="empty" x="${viewSize.x / 2}" y="${viewSize.y / 2}">No document yet, so there is nothing to render.</text>`;
  if (!on(F.bezier)) return '';
  const out: string[] = [];
  if (showConstruction() && state.doc.shapes[0]) out.push(constructionSVG(state.doc.shapes[0]));
  if (on(F.stroke) && state.showSamples) for (const s of state.doc.shapes) {
    const { left, right } = outline(s);
    left.forEach((p, k) => out.push(line(toScreen(p), toScreen(right[k]), `stroke="${C.blue}" stroke-opacity=".35"`)));
  }
  const shapes = on(F.hit) ? [selectedShape()].filter((s) => !!s) : state.doc.shapes;
  for (const s of shapes) out.push(chromeSVG(s, hovered));
  if (on(F.hit) && hovered?.kind === 'curve' && showProbe()) out.push(probeSVG(hovered));
  return out.join('');
}

function chromeSVG(shape: Shape, hovered: Hovered) {
  const out: string[] = [], hs = handlesOf(shape), S = toScreen;
  const segs = segments(shape);
  const box = hs.find((h) => h.kind === 'resize')?.drawnBox;
  if (box) {
    const a = S(box.min), size = offset(a, S(box.max));
    out.push(`<rect x="${round2(a.x)}" y="${round2(a.y)}" width="${round2(size.x)}" height="${round2(size.y)}" fill="none" stroke="#b9bec7" stroke-dasharray="3 3"/>`);
  }
  for (const h of hs) {                                     // decorations under the dots
    if (h.kind === 'width' && h.side === 'left') {
      const n = shape.nodes[h.i], right = add(n.at, scale(nodeNormal(shape, h.i), -n.width.right));
      out.push(line(S(h.at), S(right), 'stroke="#9aa1ad" stroke-opacity=".5"'));
    }
    if (h.kind === 'tension') { const r = tensionRail(segs[h.i]); out.push(line(S(h.at), S(add(r.mid, scale(r.rail, r.kAtCorner))), 'stroke="#9aa1ad" stroke-dasharray="2 3"')); }
    if (h.kind === 'out' || h.kind === 'in') out.push(line(S(shape.nodes[h.i].at), S(h.at), `stroke="${C.blue}" stroke-opacity=".7"`));
  }
  for (const h of [...hs].reverse()) {                      // reversed so high-priority handles are on top
    const p = S(h.at), hot = sameHandle(h, hovered), g = hot ? 2 : 0;
    const ring = hot ? `stroke="${C.blue}" stroke-width="2"` : '';
    if (h.kind === 'node') {
      const corner = !shape.nodes[h.i].smooth;
      out.push(corner
        ? `<rect x="${round2(p.x - 4 - g)}" y="${round2(p.y - 4 - g)}" width="${8 + 2 * g}" height="${8 + 2 * g}" transform="rotate(45 ${round2(p.x)} ${round2(p.y)})" fill="${C.green}" ${ring || 'stroke="#fff" stroke-width="1.5"'}/>`
        : circle(p, 4.5 + g, `fill="${C.green}" ${ring || 'stroke="#fff" stroke-width="1.5"'}`));
    } else if (h.kind === 'in' || h.kind === 'out') out.push(circle(p, 3.5 + g, `fill="${C.blue}" ${ring}`));
    else if (h.kind === 'width') out.push(circle(p, 4 + g, `fill="#fff" ${ring || 'stroke="#80868f"'}`));
    else if (h.kind === 'tension') out.push(circle(p, 3.5 + g, `fill="#fff" ${ring || 'stroke="#80868f"'}`));
    else if (h.kind === 'resize') out.push(square(p, 3.5 + g, `fill="#fff" ${ring || 'stroke="#80868f"'}`));
    if (hot && h.kind === 'tension') out.push(label(add(p, V(10, -8)), `tension ${tensionOf(segs[h.i]).toFixed(2)}`));
    if (hot && h.kind === 'width') { const n = shape.nodes[h.i]; out.push(label(add(p, V(10, -8)), `width ${round2(n.width.left)} | ${round2(n.width.right)}`)); }
  }
  return out.join('');
}

function probeSVG(hit: Extract<Hit, { kind: 'curve' }>) {
  const seg = segments(hit.shape)[hit.seg], p = toScreen(hit.point);
  const dir = unit(directionAt(seg, hit.t)), normal = normalAt(seg, hit.t);
  return line(add(p, scale(dir, -34)), add(p, scale(dir, 34)), 'stroke="#80868f"') +
    line(p, add(p, scale(normal, 40)), `stroke="${C.green}" stroke-width="2"`) +
    circle(add(p, scale(normal, 40)), 2.5, `fill="${C.green}"`) +
    circle(p, 4, `fill="#fff" stroke="${C.blue}" stroke-width="2"`) +
    label(add(p, V(10, 16)), `segment ${hit.seg} · t = ${hit.t.toFixed(2)}`);
}

function constructionSVG(shape: Shape) {
  // Chapter 2's picture: the lines `construction` walks along, on the first segment.
  const seg = segments(shape)[0], t = state.sliderT, S = toScreen;
  const { a, b, c, d, e, point } = construction(seg, t);
  const colors = ['#9aa1ad', '#7fa3ea', '#3a6fd8'];
  const traced = Array.from({ length: 41 }, (_, k) => S(pointOnCurve(seg, (k / 40) * t)));
  const out = [polyline(traced, 'stroke="#e0662f" stroke-width="3" stroke-opacity=".6"')];
  [seg, [a, b, c], [d, e]].forEach((pts, level) => {
    out.push(polyline(pts.map(S), `stroke="${colors[level]}" ${level === 0 ? 'stroke-dasharray="4 3"' : ''}`));
    if (level > 0) pts.forEach((p) => out.push(circle(S(p), 3, `fill="${colors[level]}"`)));
  });
  out.push(circle(S(point), 5, 'fill="#e0662f" stroke="#fff" stroke-width="1.5"'), label(add(S(point), V(9, -9)), `t = ${t.toFixed(2)}`));
  seg.forEach((p, k) => out.push(label(add(S(p), V(8, 16)), `P${k}`)));
  return out.join('');
}

function cursorFor(h: Hovered) {
  if (gesture?.cursor) return gesture.cursor;
  if ((spaceDown || previewing()) && on(F.viewport)) return 'grab'; // in preview a drag only pans
  if (on(F.create) && state.tool === 'ellipse') return 'crosshair';
  if (!h) return 'default';
  if (h.kind === 'resize') return h.dir.x && h.dir.y ? (h.dir.x * h.dir.y > 0 ? 'nwse-resize' : 'nesw-resize') : h.dir.x ? 'ew-resize' : 'ns-resize';
  if (h.kind === 'body' || h.kind === 'curve' || h.kind === 'move') return on(F.transform) ? 'move' : 'pointer';
  return on(F.drag) ? 'grab' : 'pointer';
}

function describe(h: Hovered): string {
  if (!h) return 'nothing';
  switch (h.kind) {
    case 'node': return `node ${h.i}`;
    case 'in': case 'out': return `${h.kind}-handle of node ${h.i}`;
    case 'width': return `width handle, node ${h.i}, ${h.side} side`;
    case 'tension': return `tension handle, segment ${h.i}`;
    case 'resize': return 'scale handle';
    case 'curve': return `curve, segment ${h.seg}, t=${h.t.toFixed(2)}`;
    case 'body': return 'shape fill';
    case 'move': return 'shape';
  }
}

const roundJSON = (_key: string, v: unknown) => (typeof v === 'number' ? round2(v) : v);

function drawUI() {
  for (const el of document.querySelectorAll<HTMLElement>('[data-f]')) el.hidden = !on(+el.dataset.f!);
  for (const b of document.querySelectorAll<HTMLElement>('[data-tool]')) b.setAttribute('aria-pressed', String(state.tool === b.dataset.tool));
  $('previewBtn').setAttribute('aria-pressed', String(state.preview));
  $<HTMLButtonElement>('undoBtn').disabled = !state.past.length;
  $<HTMLButtonElement>('redoBtn').disabled = !state.future.length;
  const s = selectedShape();
  widthInput.disabled = !s;
  $<HTMLButtonElement>('exportBtn').disabled = !state.doc.shapes.length;
  if (s && !widthBefore) {                                  // don't fight the thumb mid-drag; resync after (e.g. undo)
    const avg = s.nodes.reduce((sum, n) => sum + n.width.left + n.width.right, 0) / s.nodes.length;
    widthInput.max = String(Math.max(+widthInput.max, Math.ceil(avg))); // width handles can go past the slider's usual range
    widthInput.value = String(avg);
  }

  const bits = [];
  if (on(F.create)) bits.push(`tool: ${state.tool}`);
  if (on(F.viewport)) bits.push(`zoom ${Math.round(camera().zoom * 100)}%`);
  if (on(F.hit)) bits.push(`under pointer: ${describe(gesture?.target ?? state.hover)}`);
  if (on(F.undo)) bits.push(`history ${state.past.length} back / ${state.future.length} forward`);
  $('status').textContent = bits.join('  ·  ');
  $('status').hidden = !bits.length;

  if ($<HTMLDetailsElement>('inspector').open) {
    $('json').textContent = JSON.stringify({
      document: state.doc,
      view: { camera: state.cam, tool: state.tool, selected: state.selected, preview: state.preview },
    }, roundJSON, 1);
  }
}

// ── input wiring ────────────────────────────────────────────────────
const screenPt = (e: MouseEvent) => { const r = svg.getBoundingClientRect(); return V(e.clientX - r.left, e.clientY - r.top); };

const refreshHover = (e: MouseEvent) => {
  state.hover = on(F.hit) && !previewing() ? hitTest(screenPt(e), grabRadiusFor(e)) : null;
};
let pointerScreen: Point | null = null;                   // last pointer position over the canvas (for chapter 3's map)
let gesturePointer: number | null = null;                   // one gesture at a time, owned by one pointer
const editing = () => gesture || widthBefore;               // an open transaction: no undo/preview/delete until it ends
svg.addEventListener('pointerdown', (e) => {
  if (e.button === 2 || editing()) return;                  // one edit at a time: no second finger, no slider drag
  (document.activeElement as HTMLElement | null)?.blur();
  if (e.pointerType !== 'mouse') refreshHover(e);           // touch has no hover: a tap shows it
  gesture = startGesture(screenPt(e), e);
  if (gesture) {
    gesturePointer = e.pointerId;
    svg.setPointerCapture(e.pointerId);                     // keep receiving moves outside the canvas
    e.preventDefault();
  }
  render();
});
svg.addEventListener('pointermove', (e) => {
  pointerScreen = screenPt(e);
  if (gesture) { if (e.pointerId === gesturePointer) gesture.move(screenPt(e), e); }
  else if (e.pointerType === 'mouse') refreshHover(e);
  render();
});
const endGesture = (e: PointerEvent) => {
  if (!gesture || e.pointerId !== gesturePointer) return;
  if (e.type === 'pointercancel') gesture.cancel?.(); else gesture.up?.();
  gesture = null;
  refreshHover(e);                                          // the geometry may have moved under the pointer
  render();
};
svg.addEventListener('pointerup', endGesture);
svg.addEventListener('pointercancel', endGesture);
svg.addEventListener('pointerleave', (e) => { pointerScreen = null; if (!gesture && e.pointerType === 'mouse') state.hover = null; render(); });
$('stage').addEventListener('pointerenter', () => { overStage = true; });
$('stage').addEventListener('pointerleave', () => { overStage = false; });

svg.addEventListener('wheel', (e) => {
  if (!on(F.viewport)) return;                              // before chapter 3 the page just scrolls
  e.preventDefault();
  if (gesture) return;                                      // a drag measures from where the camera was: don't move it mid-drag
  if (e.ctrlKey || e.metaKey) zoomAt(screenPt(e), Math.exp(-clamp(e.deltaY, -30, 30) * 0.01)); // pinch arrives as ctrl+wheel
  else state.cam.center = add(state.cam.center, scale(V(e.deltaX, e.deltaY), 1 / state.cam.zoom));
  refreshHover(e);                                          // the world moved under a still pointer
  render();
}, { passive: false });

addEventListener('keydown', (e) => {
  // Sliders and checkboxes keep shortcuts working (they don't take letters); text fields would not.
  if ((e.target as Element).closest?.('textarea, select, input:not([type=range]):not([type=checkbox])') || editing()) return;
  const k = e.key.toLowerCase(), mod = e.metaKey || e.ctrlKey;
  if (mod && k === 'z' && on(F.undo)) { e.shiftKey ? redo() : undo(); }
  else if (mod && k === 'y' && on(F.undo)) redo();
  else if (mod || e.altKey) return;
  else if (k === 'v' && on(F.create)) state.tool = 'edit';
  else if (k === 'e' && on(F.create)) state.tool = 'ellipse';
  else if (k === 'p' && on(F.preview)) state.preview = !state.preview;
  else if ((k === 'backspace' || k === 'delete') && on(F.create) && !previewing() && selectedShape()) {
    const before = snapshot();
    state.doc.shapes = state.doc.shapes.filter((s) => s.id !== state.selected);
    state.selected = null;
    commit(before);
  } else if (k === ' ' && overStage && on(F.viewport)) spaceDown = true;
  else return;
  e.preventDefault();
  render();
});
addEventListener('keyup', (e) => { if (e.key === ' ') { spaceDown = false; render(); } });
addEventListener('blur', () => { spaceDown = false; });

for (const b of document.querySelectorAll<HTMLElement>('[data-tool]')) b.onclick = () => { state.tool = b.dataset.tool as Tool; render(); };
$('undoBtn').onclick = () => { if (!editing()) undo(); render(); };
$('redoBtn').onclick = () => { if (!editing()) redo(); render(); };
$('zoomIn').onclick = () => { if (!gesture) zoomAt(viewMiddle(), 1.25); render(); };
$('zoomOut').onclick = () => { if (!gesture) zoomAt(viewMiddle(), 0.8); render(); };
$('previewBtn').onclick = () => { if (!editing()) state.preview = !state.preview; render(); };
$('resetView').onclick = () => { if (!gesture) state.cam = { center: V(0, 0), zoom: 1 }; render(); };
$('exportBtn').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([exportSVG()], { type: 'image/svg+xml' }));
  a.download = 'outline.svg';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
let widthBefore: string | null = null;                      // the slider is one transaction per drag too
widthInput.addEventListener('input', () => {
  if (gesture) return render();                             // a canvas drag owns the document right now
  widthBefore ??= snapshot();
  const half = +widthInput.value / 2;
  for (const n of selectedShape()?.nodes ?? []) n.width = { left: half, right: half };
  render();
});
// End the slider transaction on release too: 'change' doesn't fire if the thumb ends where it started.
const endWidth = () => { if (!widthBefore) return; commit(widthBefore); widthBefore = null; render(); };
widthInput.addEventListener('change', endWidth);
widthInput.addEventListener('blur', endWidth);
addEventListener('pointerup', endWidth, true);
addEventListener('pointercancel', endWidth, true);
$('inspector').addEventListener('toggle', render);
for (const ev of ['focus', 'blur']) sliderT.addEventListener(ev, render);
sliderT.addEventListener('input', () => { state.sliderT = +sliderT.value; $<HTMLOutputElement>('dcTout').value = state.sliderT.toFixed(2); render(); });
$<HTMLInputElement>('samples').addEventListener('change', (e) => { state.showSamples = (e.target as HTMLInputElement).checked; render(); });

new ResizeObserver(() => { viewSize = V(svg.clientWidth, svg.clientHeight); render(); }).observe(svg);

// ── the guide: progressive disclosure ───────────────────────────────
const sections = [...document.querySelectorAll<HTMLElement>('section[data-ch]')];
const toc = $('toc');
toc.innerHTML = sections.map((s) => `<li><button data-go="${s.dataset.ch}"><span class="n">${s.dataset.ch}</span>${s.dataset.title}</button></li>`).join('');
toc.onclick = (e) => { const b = (e.target as Element).closest<HTMLElement>('button[data-go]'); if (b) sections[+b.dataset.go!].scrollIntoView({ behavior: 'smooth' }); };

// Which chapter is being read: the last section crossing a band 60–70% down the viewport.
const visible = new Set<number>();
const readingObserver = new IntersectionObserver((entries) => {
  for (const en of entries) {
    const ch = +(en.target as HTMLElement).dataset.ch!;
    if (en.isIntersecting) visible.add(ch); else visible.delete(ch);
  }
  if (!visible.size) return;
  state.reading = Math.max(...visible);
  showChapterInURL(state.reading);
  toc.querySelectorAll('li').forEach((li, i) => li.classList.toggle('current', i === state.reading));
  render();
}, { rootMargin: '-60% 0px -30% 0px' });
sections.forEach((s) => readingObserver.observe(s));

function setLevel(level: number, scroll: boolean) {
  state.level = clamp(level, 0, LAST);
  state.override = null;
  localStorage.setItem(LEVEL_KEY, String(state.level));
  if (on(F.hit) && !selectedShape() && state.doc.shapes[0]) state.selected = state.doc.shapes[0].id;
  syncGuide();
  render();
  if (scroll) sections[state.level].scrollIntoView({ behavior: 'smooth' });
}

function syncGuide() {
  sections.forEach((s) => { s.hidden = +s.dataset.ch! > state.level; });
  toc.querySelectorAll('li').forEach((li, i) => { li.querySelector('button')!.disabled = i > state.level; });
  $('progress').textContent = `Chapter ${state.level} of ${LAST}`;
  const next = $('next');
  next.hidden = state.level >= LAST;
  if (!next.hidden) next.textContent = `${state.level === 0 ? 'Start' : 'Next'}: ${sections[state.level + 1].dataset.title} →`;
  sections.forEach((s) => {
    const btn = s.querySelector('.compare');
    if (!btn) return;
    const pressed = state.override === +s.dataset.ch! - 1;
    btn.setAttribute('aria-pressed', String(pressed));
    btn.textContent = pressed ? 'Turn it back on' : 'Compare without this';
  });
  $('banner').hidden = state.override === null;
  if (state.override !== null) $('bannerText').textContent = `Showing the editor without “${sections[state.override + 1].dataset.title}” and later chapters.`;
}

$('next').onclick = () => editing() || setLevel(state.level + 1, true);
$('unlockAll').onclick = () => editing() || setLevel(LAST, false);
$('restart').onclick = () => {
  if (editing()) return;                                    // not in the middle of a drag
  state.doc = startingDoc();
  Object.assign(state, { past: [], future: [], cam: { center: V(0, 0), zoom: 1 }, tool: 'edit', selected: null, preview: false });
  setLevel(0, false);
  scrollTo({ top: 0, behavior: 'smooth' });
};
$('resetDoc').onclick = () => {
  // Back to the starting circle, keeping chapter progress. One undo step, in case it was a misclick.
  if (editing()) return;
  const before = snapshot();
  state.doc = startingDoc();
  commit(before);
  Object.assign(state, { cam: { center: V(0, 0), zoom: 1 }, tool: 'edit', preview: false, hover: null });
  state.selected = on(F.hit) ? state.doc.shapes[0].id : null;
  render();
};
$('restore').onclick = () => { if (editing()) return; state.override = null; syncGuide(); render(); };
for (const s of sections) {
  const btn = s.querySelector<HTMLElement>('.compare');
  if (btn) btn.onclick = () => {
    if (editing()) return;                                  // not in the middle of a drag
    const n = +s.dataset.ch! - 1;
    state.override = state.override === n ? null : n;
    state.hover = null;
    syncGuide();
    render();
  };
}

// The chapter being read lives in the address bar (?chapter=5), so any chapter can be linked to.
// replaceState changes the URL without adding a Back-button step for every scroll.
function showChapterInURL(chapter: number) {
  const url = new URL(location.href);
  if (chapter > 0) url.searchParams.set('chapter', String(chapter)); else url.searchParams.delete('chapter');
  if (url.href !== location.href) history.replaceState(null, '', url);
}

// Open at a linked chapter (unlocking up to it), or else at the furthest one unlocked before.
const linked = new URLSearchParams(location.search).get('chapter');
const openAt = linked === null ? state.level : clamp(Math.round(+linked) || 0, 0, LAST);
history.scrollRestoration = 'manual';                    // we decide where the page opens, not the browser
setLevel(Math.max(state.level, openAt), false);
if (openAt > 0) sections[openAt].scrollIntoView({ behavior: 'instant' });
showChapterInURL(openAt);                                // tidy the URL now (e.g. ?chapter=abc or 0)
