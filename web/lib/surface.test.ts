import { describe, expect, it } from "vitest";
import type { Reading } from "./sketchLine";
import { buildSurface, cleanGrid, smoothGrid, surfaceSize, toStl } from "./surface";

const OPTS = { tiltSpanDeg: 30, sweepDeg: 45, offsetCm: 0, maxCm: NaN, smoothing: 0 };

// Readings for a grid of distances, in the scanner's back-and-forth order.
// null = out of range; "bad" = unstable.
function scan(grid: (number | null | "bad")[][]): Reading[] {
  return grid.flatMap((cells, row) => {
    const readings = cells.map((cell, col): Reading => ({
      row: row + 1,
      rows: grid.length,
      xDeg: Math.round(col * 18) / 10,
      yMicrosteps: row * 10,
      adc: 300,
      volts: 1.4,
      cm: cell === "bad" ? 55 : cell,
      invalid: false,
      spreadV: cell === "bad" ? 0.5 : 0.01,
      unstable: cell === "bad",
    }));
    return row % 2 === 0 ? readings : readings.reverse();
  });
}

const flat = (rows: number, cols: number, cm = 30) =>
  Array.from({ length: rows }, () => Array.from({ length: cols }, (): number | null => cm));

describe("cleanGrid", () => {
  it("replaces a lone spike with its neighbours' middle value", () => {
    const grid = flat(5, 5);
    grid[2][2] = 60;
    expect(cleanGrid(grid)).toEqual(flat(5, 5));
  });

  it("keeps a real edge between an object and the wall behind it", () => {
    const grid = flat(4, 6).map((row) => row.map((_, c) => (c < 3 ? 25 : 70)));
    expect(cleanGrid(grid)).toEqual(grid);
  });

  it("fills a single missing point", () => {
    const grid = flat(3, 3);
    grid[1][1] = null;
    expect(cleanGrid(grid)).toEqual(flat(3, 3));
  });

  it("leaves a larger gap empty", () => {
    const grid = flat(4, 4);
    grid[1][1] = grid[1][2] = grid[2][1] = grid[2][2] = null;
    expect(cleanGrid(grid)).toEqual(grid);
  });
});

describe("smoothGrid", () => {
  const ripple = flat(5, 5).map((row, r) => row.map((_, c) => 30 + ((r + c) % 2 ? 0.4 : -0.4)));
  const spread = (grid: (number | null)[][]) => {
    const values = grid.flat().filter((v): v is number => v !== null);
    return Math.max(...values) - Math.min(...values);
  };

  it("evens out small ripples", () => expect(spread(smoothGrid(ripple, 1))).toBeLessThan(0.4));

  it("smooths more with more passes", () =>
    expect(spread(smoothGrid(ripple, 3))).toBeLessThan(spread(smoothGrid(ripple, 1))));

  it("keeps an object's edge sharp", () => {
    const grid = flat(4, 6).map((row) => row.map((_, c) => (c < 3 ? 25 : 70)));
    expect(smoothGrid(grid, 3)).toEqual(grid);
  });

  it("keeps gaps empty", () => {
    const grid = flat(3, 3);
    grid[1][1] = null;
    expect(smoothGrid(grid, 2)[1][1]).toBeNull();
  });

  it("does nothing with no passes or a blank setting", () => {
    expect(smoothGrid(ripple, 0)).toEqual(ripple);
    expect(smoothGrid(ripple, NaN)).toEqual(ripple);
  });
});

describe("surfaceSize", () => {
  it("measures a flat board across the default sweep and tilt", () => {
    const size = surfaceSize(buildSurface(scan(flat(46, 26)), OPTS))!;
    expect(size.width).toBeCloseTo(23, 0);
    expect(size.height).toBeCloseTo(15.5, 0);
  });

  it("has no size without a surface", () =>
    expect(surfaceSize({ points: [], triangles: [] })).toBeNull());
});

describe("toStl", () => {
  it("writes one facet per triangle", () => {
    const stl = toStl(buildSurface(scan(flat(2, 2)), OPTS));
    expect(stl.startsWith("solid scan\n")).toBe(true);
    expect(stl.endsWith("endsolid scan\n")).toBe(true);
    expect(stl.match(/facet normal/g)).toHaveLength(2);
    expect(stl.match(/vertex /g)).toHaveLength(6);
    expect(stl).not.toMatch(/NaN/);
  });
});

describe("buildSurface", () => {
  it("smooths ripples when asked", () => {
    const grid = flat(5, 5).map((row, r) => row.map((_, c) => 30 + ((r + c) % 2 ? 0.4 : -0.4)));
    const cms = buildSurface(scan(grid), { ...OPTS, smoothing: 2 }).points.map((p) => p.cm);
    expect(Math.max(...cms) - Math.min(...cms)).toBeLessThan(0.4);
  });

  it("joins a flat grid into two triangles per square", () => {
    const s = buildSurface(scan(flat(3, 3)), OPTS);
    expect(s.points).toHaveLength(9);
    expect(s.triangles).toHaveLength(8 * 3);
  });

  it("gives the same surface whichever way each row was swept", () => {
    const readings = scan(flat(3, 4));
    const sorted = [...readings].sort(
      (a, b) => a.yMicrosteps! - b.yMicrosteps! || a.xDeg! - b.xDeg!,
    );
    expect(buildSurface(readings, OPTS)).toEqual(buildSurface(sorted, OPTS));
  });

  it("leaves a gap where the distance jumps, instead of stretching across it", () => {
    const grid = flat(3, 4).map((row) => row.map((_, c) => (c < 2 ? 25 : 70)));
    const s = buildSurface(scan(grid), OPTS);
    expect(s.points).toHaveLength(12);
    expect(s.triangles).toHaveLength(8 * 3);
  });

  it("leaves out points beyond the distance limit", () => {
    const grid = flat(3, 3).map((row) => row.map((_, c) => (c < 2 ? 30 : 70)));
    const s = buildSurface(scan(grid), { ...OPTS, maxCm: 40 });
    expect(s.points).toHaveLength(6);
    expect(s.triangles).toHaveLength(4 * 3);
  });

  it("drops an unstable reading and fills it in from its neighbours", () => {
    const grid: (number | null | "bad")[][] = flat(3, 3);
    grid[1][1] = "bad";
    const s = buildSurface(scan(grid), OPTS);
    expect(s.points).toHaveLength(9);
    expect(s.points.every((p) => p.cm === 30)).toBe(true);
    expect(s.triangles).toHaveLength(8 * 3);
  });

  it("puts the middle of the grid straight ahead", () => {
    const s = buildSurface(scan(flat(46, 26)), OPTS);
    // The nearest readings sit half a step either side of dead centre.
    const mid = s.points.find((p) => Math.abs(p.x) < 0.6 && Math.abs(p.y) < 0.3);
    expect(mid?.z).toBeCloseTo(30, 0);
  });

  it("only uses vertex numbers that exist", () => {
    const grid = flat(4, 4);
    grid[0][0] = null;
    const s = buildSurface(scan(grid), OPTS);
    expect(Math.max(...s.triangles)).toBeLessThan(s.points.length);
  });

  it.each([
    ["no readings", [] as Reading[], OPTS],
    ["a blank tilt angle", scan(flat(3, 3)), { ...OPTS, tiltSpanDeg: NaN }],
    ["test readings with no position", scan(flat(2, 2)).map((r) => ({ ...r, row: null, xDeg: null, yMicrosteps: null })), OPTS],
  ])("is empty for %s", (_, readings, opts) =>
    expect(buildSurface(readings, opts)).toEqual({ points: [], triangles: [] }));
});
