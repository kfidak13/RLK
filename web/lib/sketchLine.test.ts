import { describe, expect, it } from "vitest";
import {
  nearPoints,
  parseCsv,
  parseLine,
  parseSettings,
  type Reading,
  scanSettingsProblem,
  scanSize,
  scanWarning,
  sweepMicrosteps,
  testVerdict,
  toCsv,
  toPoint,
} from "./sketchLine";

const ROW =
  "Row 3/46 | X: 12.4 deg | Y: 20 microsteps | ADC: 412 | Voltage: 2.013 V | Distance: 34.2 cm (approx)";

const reading = (patch: Partial<Reading>): Reading => ({
  row: 1,
  rows: 46,
  xDeg: 22.5,
  yMicrosteps: 225,
  adc: 300,
  volts: 1.466,
  cm: 30,
  invalid: false,
  spreadV: null,
  unstable: false,
  ...patch,
});

describe("parseLine", () => {
  it("reads every field of a point line", () =>
    expect(parseLine(ROW)).toEqual({
      row: 3,
      rows: 46,
      xDeg: 12.4,
      yMicrosteps: 20,
      adc: 412,
      volts: 2.013,
      cm: 34.2,
      invalid: false,
      spreadV: null,
      unstable: false,
    }));

  it("reads a test line with no position", () =>
    expect(
      parseLine("ADC: 300 | Voltage: 1.466 V | Distance: 18.1 cm (approx)"),
    ).toEqual({ row: null, rows: null, xDeg: null, yMicrosteps: null, adc: 300, volts: 1.466, cm: 18.1, invalid: false, spreadV: null, unstable: false }));

  it("reads out-of-range as a reading with no distance that isn't invalid", () =>
    expect(
      parseLine(
        "Row 1/46 | X: 0.0 deg | Y: 0 microsteps | ADC: 40 | Voltage: 0.196 V | Distance: Outside nominal measuring range",
      ),
    ).toMatchObject({ cm: null, invalid: false }));

  it("reads an invalid signal as a reading with no distance", () =>
    expect(
      parseLine("ADC: 3 | Voltage: 0.015 V | Distance: Invalid signal - check wiring/power"),
    ).toMatchObject({ adc: 3, cm: null, invalid: true }));

  it("reads the spread the sketch measured", () =>
    expect(parseLine(`${ROW} | Spread: 0.015 V`)).toMatchObject({ cm: 34.2, spreadV: 0.015, unstable: false }));

  it("reads a point the sketch marked unstable", () =>
    expect(parseLine(`${ROW} | Spread: 0.782 V | Unstable`)).toMatchObject({
      cm: 34.2,
      spreadV: 0.782,
      unstable: true,
    }));

  it("reads a spread after an out-of-range distance", () =>
    expect(
      parseLine("ADC: 40 | Voltage: 0.196 V | Distance: Outside nominal measuring range | Spread: 0.005 V"),
    ).toMatchObject({ cm: null, spreadV: 0.005 }));

  it("reads a negative position", () =>
    expect(parseLine(ROW.replace("X: 12.4", "X: -1.5"))?.xDeg).toBe(-1.5));

  it("ignores a junk byte stuck to the front", () =>
    expect(parseLine(`�${ROW}`)?.row).toBe(3));

  it.each([
    "Sharp IR scanner ready.",
    "Scan started.",
    "Scan complete: 46 rows.",
    "Final X microsteps: 400",
    "t = test distance without moving",
    "",
  ])("ignores status line %j", (line) => expect(parseLine(line)).toBeNull());
});

describe("toPoint", () => {
  it("the middle of the sweep and travel is straight ahead", () => {
    const p = toPoint(reading({}), 30, 45)!;
    expect(p.x).toBeCloseTo(0);
    expect(p.y).toBeCloseTo(0);
    expect(p.z).toBeCloseTo(30);
  });

  it("the start of the sweep is half the sweep to one side", () => {
    const p = toPoint(reading({ xDeg: 0 }), 30, 45)!;
    expect(p.x).toBeCloseTo(-30 * Math.sin((22.5 * Math.PI) / 180));
  });

  it("centres a wider sweep", () => {
    const p = toPoint(reading({ xDeg: 45 }), 30, 90)!;
    expect(p.x).toBeCloseTo(0);
  });

  it("the top of the travel is half the span up", () => {
    const p = toPoint(reading({ yMicrosteps: 450 }), 30, 45)!;
    expect(p.y).toBeCloseTo(30 * Math.sin((15 * Math.PI) / 180));
  });

  it.each([
    ["no distance", reading({ cm: null }), 30],
    ["no position", reading({ xDeg: null, yMicrosteps: null }), 30],
    ["a blank tilt span", reading({}), NaN],
  ])("gives no point for %s", (_, r, span) => expect(toPoint(r, span, 45)).toBeNull());
});

describe("scan settings", () => {
  it("converts the sweep to the sketch's microsteps", () => {
    expect(sweepMicrosteps(45)).toBe(400);
    expect(sweepMicrosteps(90)).toBe(800);
  });

  it("sizes the default scan like the sketch", () =>
    expect(scanSize(45, 10)).toEqual({ rows: 46, pointsPerRow: 26, minutes: 10 }));

  it("sizes a coarser scan", () =>
    expect(scanSize(90, 45)).toMatchObject({ rows: 11, pointsPerRow: 51 }));

  it("accepts the defaults and the limits", () => {
    expect(scanSettingsProblem(45, 10)).toBeNull();
    expect(scanSettingsProblem(1.8, 450)).toBeNull();
    expect(scanSettingsProblem(90, 1)).toBeNull();
  });

  it.each([
    ["a blank sweep", NaN, 10],
    ["a sweep under one point", 1, 10],
    ["a sweep over 90 degrees", 91, 10],
    ["a blank row step", 45, NaN],
    ["a row step of 0", 45, 0],
    ["a fractional row step", 45, 2.5],
    ["a row step past the travel", 45, 451],
  ])("refuses %s", (_, sweep, row) =>
    expect(scanSettingsProblem(sweep, row)).toEqual(expect.any(String)));
});

describe("parseSettings", () => {
  it("reads the settings the Arduino confirms", () =>
    expect(
      parseSettings(
        "Settings: X sweep 160 microsteps (18.0 deg) | Y 450 microsteps per row | 2 rows",
      ),
    ).toEqual({ xSweepMicrosteps: 160, yRowMicrosteps: 450 }));

  it("ignores a junk byte stuck to the front", () =>
    expect(
      parseSettings("�Settings: X sweep 400 microsteps (45.0 deg) | Y 10 microsteps per row | 46 rows"),
    ).toEqual({ xSweepMicrosteps: 400, yRowMicrosteps: 10 }));

  it.each(["Scan started.", "Sharp IR scanner ready.", ROW])("ignores %j", (line) =>
    expect(parseSettings(line)).toBeNull());
});

describe("sensor offset", () => {
  it("adds the offset to each distance", () =>
    expect(toPoint(reading({}), 30, 45, 3)!.z).toBeCloseTo(33));

  it("treats a blank offset as none", () =>
    expect(toPoint(reading({}), 30, 45, NaN)!.z).toBeCloseTo(30));
});

describe("testVerdict", () => {
  const at = (cm: number | null, invalid = false) => reading({ row: null, cm, invalid });

  it("calls steady readings steady, with their range", () =>
    expect(testVerdict([20, 20.4, 19.8, 20.1].map((cm) => at(cm)))).toBe(
      "Steady: 19.8–20.4 cm across 4 readings.",
    ));

  it("flags readings that jump around by more than 2 cm", () =>
    expect(testVerdict([20, 23.5, 19.8].map((cm) => at(cm)))).toMatch(/vary by 3.7 cm/));

  it("blames the wiring for invalid readings", () =>
    expect(testVerdict([at(20), at(null, true), at(null, true)])).toMatch(
      /^2 of 3 readings were invalid.*wires/,
    ));

  it("flags readings the sketch marked unstable, with their worst spread", () =>
    expect(
      testVerdict([at(20), { ...at(20.5), unstable: true, spreadV: 0.4 }, { ...at(19), unstable: true, spreadV: 0.78 }]),
    ).toMatch(/^2 of 3 readings were unstable.*0.78 V/));

  it("asks for a closer target when readings are out of range", () =>
    expect(testVerdict([at(20), at(null)])).toMatch(/^1 of 2 readings were out of range/));

  it("says when nothing came back", () =>
    expect(testVerdict([])).toMatch(/No readings came back/));
});

describe("scanWarning", () => {
  const many = (n: number, patch: Partial<Reading>) => Array.from({ length: n }, () => reading(patch));

  it("warns when 5% or more of a scan's readings are invalid", () =>
    expect(scanWarning([...many(95, {}), ...many(5, { cm: null, invalid: true })])).toMatch(
      /5 readings .* invalid/,
    ));

  it("stays quiet for a few invalid readings", () =>
    expect(scanWarning([...many(99, {}), ...many(1, { cm: null, invalid: true })])).toBeNull());

  it("warns when 10% or more of a scan's readings are unstable", () =>
    expect(scanWarning([...many(90, {}), ...many(10, { unstable: true })])).toMatch(/10 readings .* unstable/));

  it("stays quiet for a few unstable readings", () =>
    expect(scanWarning([...many(95, {}), ...many(5, { unstable: true })])).toBeNull());

  it("doesn't count out-of-range readings, which are just the background", () =>
    expect(scanWarning(many(50, { cm: null }))).toBeNull());
});

describe("nearPoints", () => {
  const at = (cm: number) => ({ x: 0, y: 0, z: cm, cm });
  const points = [at(20), at(35), at(35.1), at(70)];

  it("hides points farther than the limit, keeping ones exactly at it", () =>
    expect(nearPoints(points, 35).map((p) => p.cm)).toEqual([20, 35]));

  it("shows everything when the limit is blank", () =>
    expect(nearPoints(points, NaN)).toEqual(points));
});

describe("toCsv", () => {
  it("uses the sensor offset in the 3D columns", () => {
    const row = toCsv([reading({})], 30, 45, 3).trim().split("\n")[1].split(",");
    expect(Number(row.at(-1))).toBeCloseTo(33);
  });

  it("has a header and one row per reading, with blanks for missing values", () => {
    const lines = toCsv([reading({ spreadV: 0.015 }), reading({ cm: null, invalid: true })], 30, 45, 0)
      .trim()
      .split("\n");
    expect(lines[0]).toBe("row,x_deg,y_microsteps,adc,volts,cm,invalid,spread_v,unstable,x,y,z");
    expect(lines).toHaveLength(3);
    expect(lines[1].startsWith("1,22.5,225,300,1.466,30,0,0.015,0,")).toBe(true);
    expect(lines[2]).toBe("1,22.5,225,300,1.466,,1,,0,,,");
  });
});

describe("parseCsv", () => {
  it("reads back what Save CSV wrote", () => {
    const saved = [
      reading({ row: 1, rows: 2, xDeg: 0, yMicrosteps: 0, spreadV: 0.012 }),
      reading({ row: 1, rows: 2, xDeg: 1.8, yMicrosteps: 0, cm: null, invalid: true }),
      reading({ row: 2, rows: 2, xDeg: 1.8, yMicrosteps: 10, cm: 41.5, unstable: true, spreadV: 0.4 }),
    ];
    expect(parseCsv(toCsv(saved, 30, 45, 0))).toEqual(saved);
  });

  it("reads a file from before the invalid and spread columns", () =>
    expect(parseCsv("row,x_deg,y_microsteps,adc,volts,cm,x,y,z\n1,22.5,225,300,1.466,30,0,0,30\n")).toEqual([
      reading({ rows: 1 }),
    ]));

  it.each(["hello", "a,b,c\n1,2,3", "row,x_deg,y_microsteps,adc,volts,cm\n1,oops,0,300,1.4,30", ""])(
    "refuses %j",
    (text) => expect(() => parseCsv(text)).toThrow(),
  );
});
