// Turns a scan's readings into a surface. The scanner reads in rows and columns, so a scan
// is treated like a picture where every pixel is a distance: clean it up, then join
// neighbouring points into triangles.
import { type Point, pointAt, type Reading, X_SAMPLE_DEG } from "./sketchLine";

export type Surface = {
  points: Point[];
  // Three point numbers per triangle.
  triangles: number[];
};

export type SurfaceOptions = {
  tiltSpanDeg: number;
  sweepDeg: number;
  offsetCm: number;
  // Blank (NaN) means no limit.
  maxCm: number;
  // How many smoothing passes to run. Blank (NaN) or 0 means none.
  smoothing: number;
};

type Grid = (number | null)[][];

// A point is a spike if fewer than this many neighbours are within SPIKE_CM of it.
const SPIKE_CM = 3;
const MIN_AGREEING_NEIGHBOURS = 2;
const MIN_NEIGHBOURS_TO_JUDGE = 3;
// A missing point is filled in when at least this many of its 8 neighbours have a distance.
const MIN_NEIGHBOURS_TO_FILL = 6;
// Neighbouring points further apart in distance than this aren't joined: it's the edge of
// an object, not one surface.
const EDGE_CM = 4;

function neighbours(grid: Grid, r: number, c: number): number[] {
  const found: number[] = [];
  for (let dr = -1; dr <= 1; dr++)
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const v = grid[r + dr]?.[c + dc];
      if (typeof v === "number") found.push(v);
    }
  return found;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];

// Replaces lone spikes and fills single missing points, each from the surrounding points.
// Every decision looks at the grid as it came in, so one fix never feeds the next.
export function cleanGrid(grid: Grid): Grid {
  const despiked = grid.map((row, r) =>
    row.map((v, c) => {
      if (v === null) return null;
      const near = neighbours(grid, r, c);
      if (near.length < MIN_NEIGHBOURS_TO_JUDGE) return v;
      const agreeing = near.filter((n) => Math.abs(n - v) <= SPIKE_CM).length;
      return agreeing < MIN_AGREEING_NEIGHBOURS ? median(near) : v;
    }),
  );
  return despiked.map((row, r) =>
    row.map((v, c) => {
      if (v !== null) return v;
      const near = neighbours(despiked, r, c);
      return near.length >= MIN_NEIGHBOURS_TO_FILL ? median(near) : null;
    }),
  );
}

const MAX_SMOOTHING_PASSES = 5;
const SELF_WEIGHT = 4;

// Evens out ripples: each pass moves a point to the average of itself and the neighbours on
// the same surface (within EDGE_CM), so an object's edge stays sharp.
export function smoothGrid(grid: Grid, passes: number): Grid {
  const count = Number.isFinite(passes) ? Math.min(Math.max(Math.round(passes), 0), MAX_SMOOTHING_PASSES) : 0;
  let current = grid;
  for (let pass = 0; pass < count; pass++) {
    const before = current;
    current = before.map((row, r) =>
      row.map((v, c) => {
        if (v === null) return null;
        const same = neighbours(before, r, c).filter((n) => Math.abs(n - v) <= EDGE_CM);
        // The point itself counts for more than any one neighbour, so curves aren't flattened fast.
        return (SELF_WEIGHT * v + same.reduce((sum, n) => sum + n, 0)) / (SELF_WEIGHT + same.length);
      }),
    );
  }
  return current;
}

// How big the surface is, in cm: width (left to right), height, and depth (near to far).
export function surfaceSize(surface: Surface): { width: number; height: number; depth: number } | null {
  if (surface.points.length === 0) return null;
  const span = (pick: (p: Point) => number) => {
    const values = surface.points.map(pick);
    return Math.max(...values) - Math.min(...values);
  };
  return { width: span((p) => p.x), height: span((p) => p.y), depth: span((p) => p.z) };
}

// The surface as an ASCII STL file, in cm, for other 3D software or a 3D printer's slicer.
export function toStl(surface: Surface): string {
  const lines = ["solid scan"];
  for (let i = 0; i < surface.triangles.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => surface.points[surface.triangles[i + k]]);
    const u = [b.x - a.x, b.y - a.y, b.z - a.z];
    const v = [c.x - a.x, c.y - a.y, c.z - a.z];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...n) || 1;
    lines.push(`facet normal ${n.map((x) => (x / length).toFixed(4)).join(" ")}`, " outer loop");
    for (const p of [a, b, c]) lines.push(`  vertex ${p.x.toFixed(3)} ${p.y.toFixed(3)} ${p.z.toFixed(3)}`);
    lines.push(" endloop", "endfacet");
  }
  lines.push("endsolid scan");
  return lines.join("\n") + "\n";
}

export function buildSurface(readings: Reading[], opts: SurfaceOptions): Surface {
  const empty: Surface = { points: [], triangles: [] };
  const placed = readings.filter((r) => r.xDeg !== null && r.yMicrosteps !== null);
  if (placed.length === 0 || !Number.isFinite(opts.tiltSpanDeg)) return empty;

  // Rows are the Y positions seen so far; columns are X in steps of one reading.
  const ys = [...new Set(placed.map((r) => r.yMicrosteps!))].sort((a, b) => a - b);
  const rowOf = new Map(ys.map((y, i) => [y, i]));
  const colOf = (xDeg: number) => Math.round(xDeg / X_SAMPLE_DEG);
  const cols = Math.max(...placed.map((r) => colOf(r.xDeg!))) + 1;

  const grid: Grid = ys.map(() => Array<number | null>(cols).fill(null));
  // Each reading's real X angle; a filled-in point uses its column's angle.
  const xDegs = ys.map(() => Array.from({ length: cols }, (_, c) => c * X_SAMPLE_DEG));
  for (const r of placed) {
    const row = rowOf.get(r.yMicrosteps!)!;
    const col = colOf(r.xDeg!);
    xDegs[row][col] = r.xDeg!;
    const usable = r.cm !== null && !r.unstable && !(r.cm > opts.maxCm);
    grid[row][col] = usable ? r.cm : null;
  }

  const clean = smoothGrid(cleanGrid(grid), opts.smoothing);
  const points: Point[] = [];
  const numbers = clean.map((row, r) =>
    row.map((cm, c) => {
      if (cm === null) return -1;
      points.push(pointAt(xDegs[r][c], ys[r], cm, opts.tiltSpanDeg, opts.sweepDeg, opts.offsetCm)!);
      return points.length - 1;
    }),
  );

  const triangles: number[] = [];
  const join = (cells: [number, number][]) => {
    const cms = cells.map(([r, c]) => clean[r][c]);
    if (cms.some((cm) => cm === null)) return;
    const present = cms as number[];
    if (Math.max(...present) - Math.min(...present) > EDGE_CM) return;
    triangles.push(...cells.map(([r, c]) => numbers[r][c]));
  };
  for (let r = 0; r + 1 < clean.length; r++)
    for (let c = 0; c + 1 < cols; c++) {
      join([[r, c], [r, c + 1], [r + 1, c]]);
      join([[r, c + 1], [r + 1, c + 1], [r + 1, c]]);
    }

  return { points, triangles };
}
