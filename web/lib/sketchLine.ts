// Reads the lines printed by firmware/scanner/scanner.ino.

export type Reading = {
  row: number | null;
  rows: number | null;
  xDeg: number | null;
  yMicrosteps: number | null;
  adc: number;
  volts: number;
  cm: number | null;
  // Almost no signal (the sketch's "Invalid signal"), which usually means a wiring or power
  // problem. Out of range is different: the sensor saw nothing between 10 and 80 cm.
  invalid: boolean;
  // How far apart the sketch's samples for this point were, in volts (null from older sketches),
  // and whether they still disagreed after its retries.
  spreadV: number | null;
  unstable: boolean;
};

export type Point = { x: number; y: number; z: number; cm: number };

// Must match the sketch's X_DEG_PER_STEP, X_SAMPLE_STEPS, X_MAX_SWEEP_STEPS and Y_TRAVEL_STEPS.
const X_DEG_PER_MICROSTEP = 90 / 800;
const X_SAMPLE_MICROSTEPS = 16;
const X_MAX_SWEEP_MICROSTEPS = 800;
const Y_TRAVEL_MICROSTEPS = 450;
// Settle, five readings and a 16-microstep move, as timed in the sketch.
const SECONDS_PER_POINT = 0.51;

// How far X turns between readings within a row.
export const X_SAMPLE_DEG = X_SAMPLE_MICROSTEPS * X_DEG_PER_MICROSTEP;

export const sweepMicrosteps =(sweepDeg: number) => Math.round(sweepDeg / X_DEG_PER_MICROSTEP);
export const sweepDegrees = (microsteps: number) => microsteps * X_DEG_PER_MICROSTEP;

export function scanSettingsProblem(sweepDeg: number, yRowMicrosteps: number): string | null {
  const sweep = sweepMicrosteps(sweepDeg);
  if (!Number.isFinite(sweep) || sweep < X_SAMPLE_MICROSTEPS || sweep > X_MAX_SWEEP_MICROSTEPS)
    return "X sweep per row must be between 1.8° and 90°.";
  if (!Number.isInteger(yRowMicrosteps) || yRowMicrosteps < 1 || yRowMicrosteps > Y_TRAVEL_MICROSTEPS)
    return `Y per row must be a whole number of microsteps from 1 to ${Y_TRAVEL_MICROSTEPS}.`;
  return null;
}

export function scanSize(sweepDeg: number, yRowMicrosteps: number) {
  const rows = Math.floor(Y_TRAVEL_MICROSTEPS / yRowMicrosteps) + 1;
  const pointsPerRow = Math.ceil(sweepMicrosteps(sweepDeg) / X_SAMPLE_MICROSTEPS) + 1;
  return {
    rows,
    pointsPerRow,
    minutes: Math.round((rows * pointsPerRow * SECONDS_PER_POINT) / 60),
  };
}

const POSITION = /Row (\d+)\/(\d+) \| X: (-?[\d.]+) deg \| Y: (-?\d+) microsteps/;
const DISTANCE = /ADC: (\d+) \| Voltage: ([\d.]+) V \| Distance: (?:([\d.]+) cm)?/;
const SPREAD = /\| Spread: ([\d.]+) V/;

export function parseLine(line: string): Reading | null {
  const distance = DISTANCE.exec(line);
  if (!distance) return null;
  const position = POSITION.exec(line);
  return {
    row: position ? Number(position[1]) : null,
    rows: position ? Number(position[2]) : null,
    xDeg: position ? Number(position[3]) : null,
    yMicrosteps: position ? Number(position[4]) : null,
    adc: Number(distance[1]),
    volts: Number(distance[2]),
    cm: distance[3] === undefined ? null : Number(distance[3]),
    invalid: line.includes("Invalid signal"),
    spreadV: SPREAD.test(line) ? Number(SPREAD.exec(line)![1]) : null,
    unstable: line.includes("| Unstable"),
  };
}

const range = (values: number[]) => ({ min: Math.min(...values), max: Math.max(...values) });
const MAX_STEADY_SPREAD_CM = 2;
const SCAN_WARNING_FRACTION = 0.05;
const UNSTABLE_WARNING_FRACTION = 0.1;

// What a batch of test readings at one target says about the sensor.
export function testVerdict(readings: Reading[]): string {
  const n = readings.length;
  if (n === 0) return "No readings came back. Check the sketch is uploaded and the Serial Monitor is closed.";
  const invalid = readings.filter((r) => r.invalid).length;
  if (invalid > 0)
    return `${invalid} of ${n} readings were invalid (almost no signal). Check the sensor's signal and power wires: wiggle the cable while testing to find a loose one.`;
  const distances = readings.flatMap((r) => (r.cm === null ? [] : [r.cm]));
  const outOfRange = n - distances.length;
  if (outOfRange > 0)
    return `${outOfRange} of ${n} readings were out of range. Aim at something flat and matte 20-60 cm away.`;
  const unstable = readings.filter((r) => r.unstable);
  if (unstable.length > 0) {
    const worst = Math.max(...unstable.map((r) => r.spreadV ?? 0));
    return `${unstable.length} of ${n} readings were unstable: the sensor's samples disagreed by up to ${worst} V. Keep the scanner and target still, and try a matte surface.`;
  }
  const { min, max } = range(distances);
  const spread = Math.round((max - min) * 10) / 10;
  if (spread > MAX_STEADY_SPREAD_CM)
    return `Readings vary by ${spread} cm (${min}–${max} cm). Keep the scanner and target still; a shiny, clear or curved surface can also cause this.`;
  return `Steady: ${min}–${max} cm across ${n} readings.`;
}

// Invalid readings in a scan usually mean a sensor wire is losing contact as the mount moves.
export function scanWarning(readings: Reading[]): string | null {
  const invalid = readings.filter((r) => r.invalid).length;
  if (invalid > 0 && invalid >= readings.length * SCAN_WARNING_FRACTION)
    return `${invalid} readings in this scan were invalid (almost no signal), which usually means a sensor wire is losing contact as the mount moves. Check and secure the sensor's wires.`;
  const unstable = readings.filter((r) => r.unstable).length;
  if (unstable > 0 && unstable >= readings.length * UNSTABLE_WARNING_FRACTION)
    return `${unstable} readings in this scan were unstable (the sensor's samples disagreed), so some points may be in the wrong place. Check the mount isn't wobbling, and try a matte surface.`;
  return null;
}

export type SketchSettings = { xSweepMicrosteps: number; yRowMicrosteps: number };

const SETTINGS = /Settings: X sweep (\d+) microsteps .*\| Y (\d+) microsteps per row/;

// The sketch prints its settings at boot and after each x or y command.
export function parseSettings(line: string): SketchSettings | null {
  const m = SETTINGS.exec(line);
  return m ? { xSweepMicrosteps: Number(m[1]), yRowMicrosteps: Number(m[2]) } : null;
}

// offsetCm: how far the sensor's front sits from where the pan and tilt axes cross. It's
// added along the beam, which matters most at close range. Blank (NaN) means none.
export function toPoint(
  r: Reading,
  tiltSpanDeg: number,
  sweepDeg: number,
  offsetCm = 0,
): Point | null {
  if (r.cm === null || r.xDeg === null || r.yMicrosteps === null) return null;
  return pointAt(r.xDeg, r.yMicrosteps, r.cm, tiltSpanDeg, sweepDeg, offsetCm);
}

export function pointAt(
  xDeg: number,
  yMicrosteps: number,
  cm: number,
  tiltSpanDeg: number,
  sweepDeg: number,
  offsetCm = 0,
): Point | null {
  if (!Number.isFinite(tiltSpanDeg)) return null;
  const pan = ((xDeg - sweepDeg / 2) * Math.PI) / 180;
  const tiltDeg = (yMicrosteps * tiltSpanDeg) / Y_TRAVEL_MICROSTEPS - tiltSpanDeg / 2;
  const tilt = (tiltDeg * Math.PI) / 180;
  const distance = cm + (Number.isFinite(offsetCm) ? offsetCm : 0);
  return {
    x: distance * Math.cos(tilt) * Math.sin(pan),
    y: distance * Math.sin(tilt),
    z: distance * Math.cos(tilt) * Math.cos(pan),
    cm,
  };
}

// Hides the background behind the object. A blank (NaN) limit shows everything.
export function nearPoints(points: Point[], maxCm: number): Point[] {
  return Number.isNaN(maxCm) ? points : points.filter((p) => p.cm <= maxCm);
}

const cell =(v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));
const round = (v: number) => Math.round(v * 100) / 100;

export function toCsv(
  readings: Reading[],
  tiltSpanDeg: number,
  sweepDeg: number,
  offsetCm: number,
): string {
  const rows = readings.map((r) => {
    const p = toPoint(r, tiltSpanDeg, sweepDeg, offsetCm);
    return [
      r.row,
      r.xDeg,
      r.yMicrosteps,
      r.adc,
      r.volts,
      r.cm,
      r.invalid ? 1 : 0,
      r.spreadV,
      r.unstable ? 1 : 0,
      p && round(p.x),
      p && round(p.y),
      p && round(p.z),
    ]
      .map(cell)
      .join(",");
  });
  return ["row,x_deg,y_microsteps,adc,volts,cm,invalid,spread_v,unstable,x,y,z", ...rows].join("\n") + "\n";
}

// Reads a scan saved with Save CSV, including ones from before the newer columns existed.
export function parseCsv(text: string): Reading[] {
  const [header, ...lines] = text.trim().split(/\r?\n/);
  const names = header.split(",");
  if (["row", "x_deg", "y_microsteps", "cm"].some((name) => !names.includes(name)))
    throw new Error("This isn't a scan saved by this page.");
  const readings = lines
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const cells = line.split(",");
      const value = (name: string) => {
        const cell = cells[names.indexOf(name)];
        return cell === undefined || cell === "" ? null : Number(cell);
      };
      return {
        row: value("row"),
        rows: null as number | null,
        xDeg: value("x_deg"),
        yMicrosteps: value("y_microsteps"),
        adc: value("adc") ?? 0,
        volts: value("volts") ?? 0,
        cm: value("cm"),
        invalid: value("invalid") === 1,
        spreadV: value("spread_v"),
        unstable: value("unstable") === 1,
      };
    });
  const damaged = readings.some(
    (r) =>
      !Number.isFinite(r.row) ||
      !Number.isFinite(r.xDeg) ||
      !Number.isFinite(r.yMicrosteps) ||
      (r.cm !== null && !Number.isFinite(r.cm)),
  );
  if (readings.length === 0 || damaged) throw new Error("This scan file is empty or damaged.");
  const rows = Math.max(...readings.map((r) => r.row!));
  return readings.map((r) => ({ ...r, rows }));
}
