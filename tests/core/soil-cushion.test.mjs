import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
export * from './src/client/features/inspections/soil-cushion/evaluation.ts';
export * from './src/client/features/inspections/automatic-rules.ts';
export * from './src/client/app/inspection-analytics.ts';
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
  assert.equal(survey.status, "measured");
  assert.deepEqual(api.summarizeCushionPlan(survey), { filled: 4, duplicate: false, maxX: 3, maxY: 4, maxDistance: 5 });
  const quality = api.createAggregate();
  api.addInspectionToAggregate(quality, { evaluationSchemaVersion: 2, moduleKey: "geo", checkStatus: survey.status });
  assert.equal(api.finalizeAggregate(quality).totalChecks, 0);
  assert.equal(api.finalizeAggregate(quality).exceededCount, 0);
  assert.equal(criteria.effectiveOn, date);
  assert.equal(criteria.confirmed, false);
  assert.deepEqual(criteria.limits, {});
  const [point] = survey.points;
  assert.deepEqual([point.dx, point.dy, point.distance], [3, -4, 5]);
  assert.deepEqual(point.checks, []);
  const zeros = points.map(reading => ({ ...reading, actual: reading.project }));
  assert.equal(api.evaluateCushionPlan(range, ids, zeros, date).survey.points[0].distance, 0);
  assert.equal(api.evaluateCushionPlan(range, ids, zeros, date).survey.status, "measured");
});

test("incomplete or duplicated plan readings cannot be saved", () => {
  const evaluate = (readings, labels = ids) => api.evaluateCushionPlan(range, labels, readings, "2026-12-05");
  const partial = evaluate(points.slice(0, 3));
  assert.equal(partial.full, false);
  assert.equal(partial.survey.status, "pending");
  assert.equal(api.summarizeCushionPlan(partial.survey).filled, 3);
  assert.equal(api.summarizeCushionPlan(evaluate([]).survey).maxDistance, null);
  assert.equal(evaluate([...points.slice(0, 3), points[0]]).full, false);
  assert.equal(evaluate([...points.slice(0, 3), { ...points[3], actual: points[0].actual }]).full, false);
  assert.equal(evaluate(points, []).full, false);
});

test("height limits are inclusive and coverage counts distinct coordinates without granting area acceptance", () => {
  const dates = ["2026-07-03", "2026-07-04", "2027-03-01"];
  assert.deepEqual(dates.map(date => api.soilCushionHeightCriteria(date).rules.geoHeight.validFrom), ["2025-01-27", "2026-07-04", "2027-03-01"]);
  assert.equal(api.soilCushionHeightCriteria("2026-02-30").confirmed, false);
  assert.equal(api.automaticCriteria("geo", "soil_cushion", { surface: "bottom" }, dates[1]).rules.geoHeight, undefined);
  const readings = Array.from({ length: 10 }, (_, i) => ({ id: `H${i + 1}`, x: i * 5, y: 1,
    project: 100, actual: [100.05, 99.95][i] ?? 100 }));
  const measure = (points = readings) => api.evaluateCushionHeight(points, dates[1]).survey;
  assert.equal(measure().status, "pending");
  assert.deepEqual(measure().coverage, { distinct: 10, duplicates: [], isolated: [] });
  assert.deepEqual(measure(readings.slice(0, 2)).points.map(point => point.status), ["ok", "ok"]);
  const large = measure([{ ...readings[0], project: 12345678, actual: 12345678.05 }]).points[0];
  assert.equal(large.delta, 50);
  assert.equal(large.status, "ok");
  const duplicate = { ...readings[9], x: 0 };
  assert.deepEqual(measure([...readings.slice(0, 9), duplicate]).coverage, { distinct: 9, duplicates: ["H10"], isolated: [] });
  const remote = { ...readings[9], x: 101 };
  assert.deepEqual(measure([...readings.slice(0, 9), remote]).coverage.isolated, ["H10"]);
  assert.equal(measure([{ ...readings[0], x: NaN }]).points.length, 0);
  assert.equal(measure([{ ...readings[0], actual: 100.05001 }, { ...readings[1], actual: 99.94999 }]).status, "bad");
});
