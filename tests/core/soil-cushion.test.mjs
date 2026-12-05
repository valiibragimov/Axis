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
const makeBasis = criteria => ({
  version: 1, range, verification: "Approved as-built survey and ППГР", minimumCount: 4, validFrom: "2025-01-27", validTo: null, system: "Site grid",
  reference: "Approved drawing, rev B, §4", points: points.map(({ id, project }) => ({ id, project, criteria }))
});

test("increasing letter and numeric ranges form four stable intersections", () => {
  assert.deepEqual(ids, ["1/А", "1/В", "4/А", "4/В"]);
  for (const invalid of [["А", "А", "1", "4"], ["В", "А", "1", "4"], ["А", "В", "4", "1"], ["А", "В", "1", "1"], ["А", "", "1", "4"]]) {
    assert.deepEqual(api.cushionIntersections(invalid, letters, numbers), []);
  }
});

test("independent X/Y, radial and rotated axis criteria preserve metric and sign", () => {
  const basis = api.projectCushionPlan([makeBasis([
    { metric: "X", min: -3, max: 3 }, { metric: "Y", min: -4, max: 4 }, { metric: "S", min: 0, max: 5 },
    { metric: "axis-offset", min: -5, max: 5, axis: { start: { x: 10, y: 20 }, end: { x: 14, y: 23 } } }
  ])], range, ids);
  const survey = api.evaluateCushionPlan(range, ids, points, basis, true);
  assert.equal(survey.status, "ok");
  const [point] = survey.points;
  assert.ok(Math.abs(point.dx - 3) < 1e-9);
  assert.ok(Math.abs(point.dy + 4) < 1e-9);
  assert.ok(Math.abs(point.distance - 5) < 1e-9);
  assert.ok(Math.abs(point.checks[3].delta + 5) < 1e-9);
  const changed = [{ ...points[0], actual: { ...points[0].actual, y: 199.9959 } }, ...points.slice(1)];
  assert.equal(api.evaluateCushionPlan(range, ids, changed, basis, true).status, "bad");
  const zeros = points.map(reading => ({ ...reading, actual: reading.project }));
  assert.equal(api.evaluateCushionPlan(range, ids, zeros, basis, true).points[0].distance, 0);
  const axis = { start: { x: 90, y: 198 }, end: { x: 110, y: 198 } };
  const axisDistance = makeBasis([{ metric: "axis", min: 0, max: 4, axis }]);
  assert.equal(api.evaluateCushionPlan(range, ids, points, axisDistance, true).points[0].status, "bad");
  const axisOffset = makeBasis([{ metric: "axis-offset", min: -4, max: 4, axis }]);
  assert.equal(api.evaluateCushionPlan(range, ids, points, axisOffset, true).points[0].status, "ok");
});

test("missing, ambiguous or mismatched project criteria and incomplete plan volumes stay pending", () => {
  const basis = makeBasis([{ metric: "S", min: 0, max: 5 }]);
  assert.equal(api.projectCushionPlan([basis, basis], range, ids), null);
  assert.equal(api.projectCushionPlan([{ ...basis, points: [] }], range, ids), null);
  assert.equal(api.projectCushionPlan([makeBasis([{ metric: "S", min: -1, max: 5 }])], range, ids), null);
  assert.equal(api.evaluateCushionPlan(range, ids, points, null, true).status, "pending");
  assert.equal(api.evaluateCushionPlan(range, ids, points, { ...basis, minimumCount: 5 }, true).status, "pending");
  assert.equal(api.evaluateCushionPlan(range, ids, points, { ...basis, verification: "" }, true).status, "pending");
  const mismatched = [{ ...points[0], project: { ...points[0].project, x: 99 } }, ...points.slice(1)];
  assert.equal(api.evaluateCushionPlan(range, ids, mismatched, basis, true).points[0].status, "pending");
  const duplicate = [...points.slice(0, 3), { ...points[3], actual: points[0].actual }];
  assert.equal(api.evaluateCushionPlan(range, ids, duplicate, makeBasis([]), true).status, "pending");
  assert.equal(api.evaluateCushionPlan(range, ids, points, basis, false).status, "pending");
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
