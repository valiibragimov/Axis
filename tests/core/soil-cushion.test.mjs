import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
export * from './src/client/features/inspections/soil-cushion/evaluation.ts';
export * from './src/client/features/inspections/automatic-rules.ts';
` }, bundle: true, write: false, platform: "node", format: "esm" });
const api = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
const range = ["А", "В", "1", "4"];
const letters = ["А", "Б", "В"];
const numbers = ["1", "2", "3", "4"];
const ids = api.cushionIntersections(range, letters, numbers);
const points = ids.map((id, i) => ({ id, project: { x: 100 + 10 * i, y: 200 + 20 * i },
  actual: { x: 100.003 + 10 * i, y: 199.996 + 20 * i } }));
test("increasing letter and numeric ranges form four stable intersections", () => {
  assert.deepEqual(ids, ["1/А", "1/В", "4/А", "4/В"]);
  for (const invalid of [["А", "А", "1", "4"], ["В", "А", "1", "4"], ["А", "В", "4", "1"], ["А", "В", "1", "1"], ["А", "", "1", "4"]]) {
    assert.deepEqual(api.cushionIntersections(invalid, letters, numbers), []);
  }
});

test("plan deviations preserve sign and radius without assigning a normative verdict", () => {
  const date = "2026-12-05";
  const { survey, criteria, full } = api.evaluateCushionPlan(range, ids, points, date);
  assert.equal(full, true);
  assert.equal(survey.status, "pending");
  assert.equal(criteria.effectiveOn, date);
  assert.equal(criteria.confirmed, false);
  assert.deepEqual(criteria.limits, {});
  const [point] = survey.points;
  assert.deepEqual([point.dx, point.dy, point.distance], [3, -4, 5]);
  assert.deepEqual(point.checks, []);
  const zeros = points.map(reading => ({ ...reading, actual: reading.project }));
  assert.equal(api.evaluateCushionPlan(range, ids, zeros, date).survey.points[0].distance, 0);
  assert.equal(api.evaluateCushionPlan(range, ids, zeros, date).survey.status, "pending");
});

test("incomplete or duplicated plan readings cannot be saved", () => {
  const evaluate = (readings, labels = ids) => api.evaluateCushionPlan(range, labels, readings, "2026-12-05");
  assert.equal(evaluate(points.slice(0, 3)).full, false);
  assert.equal(evaluate([...points.slice(0, 3), points[0]]).full, false);
  assert.equal(evaluate([...points.slice(0, 3), { ...points[3], actual: points[0].actual }]).full, false);
  assert.equal(evaluate(points, []).full, false);
});

test("height limits are inclusive, area coverage and accuracy are independent, and exceedances never average out", () => {
  const dates = ["2026-07-03", "2026-07-04", "2027-03-01"];
  assert.deepEqual(dates.map(date => api.soilCushionHeightCriteria(date).rules.geoHeight.validFrom), ["2025-01-27", "2026-07-04", "2027-03-01"]);
  assert.equal(api.soilCushionHeightCriteria("2026-02-30").confirmed, false);
  assert.equal(api.automaticCriteria("geo", "soil_cushion", { surface: "bottom" }, dates[1]).rules.geoHeight, undefined);
  const readings = Array.from({ length: 10 }, (_, i) => ({ id: `H${i + 1}`, location: `Corner / axis label ${i + 1}`,
    project: 100, actual: [100.05, 99.95][i] ?? 100 }));
  const proof = { coverageConfirmed: true, area: "Area 1", reference: "Scheme 1 survey record 2", accuracyMm: 10 };
  const measure = (points = readings, evidence = proof, full = true) => api.evaluateCushionHeight(points, evidence, dates[1], full).survey;
  assert.equal(measure().status, "ok");
  const large = measure([{ ...readings[0], project: 12345678, actual: 12345678.05 }]).points[0];
  assert.equal(large.delta, 50);
  assert.equal(large.status, "ok");
  assert.equal(measure(readings.slice(0, 2)).status, "pending");
  assert.deepEqual(measure(readings.slice(0, 2)).points.map(point => point.status), ["ok", "ok"]);
  assert.equal(measure(readings, { ...proof, accuracyMm: 10.01 }).status, "pending");
  assert.equal(measure(readings, { ...proof, accuracyMm: null }).status, "pending");
  assert.equal(measure(readings, { ...proof, coverageConfirmed: false }).status, "pending");
  assert.equal(measure(readings.map(point => ({ ...point, location: "Same place" }))).status, "pending");
  assert.equal(measure(readings, proof, false).status, "pending");
  assert.equal(measure([{ ...readings[0], actual: 100.05001 }, { ...readings[1], actual: 99.94999 }]).status, "bad");
});
