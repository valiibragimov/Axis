import { compareMeasurement, measurementDeltaMm, type AcceptanceCriteria, type AppliedRule } from "../acceptance.js";
import { soilCushionHeightCriteria } from "../automatic-rules.js";
import { planDeviation } from "../geodesy/axis-evaluation.js";

export type SurveyStatus = "ok" | "bad" | "pending";
export type AxisRange = [firstLetter: string, lastLetter: string, firstNumber: string, lastNumber: string];
type XY = { x: number; y: number };
export type PlanReading = { id: string; project: XY; actual: XY };
type HeightLevels = { id: string; project: number; actual: number };
export type HeightReading = HeightLevels & XY;
type LegacyHeightPoint = HeightLevels & { location: string; delta: number; status: SurveyStatus };
type HeightSurveyEvidence = { area: string; reference: string; coverageConfirmed: boolean; accuracyMm: number | null };
type PlanPoint = PlanReading & NonNullable<ReturnType<typeof planDeviation>> & { status: SurveyStatus; checks: unknown[] };
type HeightPoint = HeightReading & { delta: number; status: SurveyStatus };
type HeightCoverage = { distinct: number; duplicates: string[]; isolated: string[] };

export type CushionSurvey =
  | { version: 1; kind: "plan"; range: AxisRange; points: PlanPoint[]; basis: { reference: string } | null; status: SurveyStatus | "measured" }
  | { version: 1; kind: "height"; points: LegacyHeightPoint[]; evidence: HeightSurveyEvidence; rule: AppliedRule | null; status: SurveyStatus }
  | { version: 2; kind: "height"; points: HeightPoint[]; coverage: HeightCoverage; rule: AppliedRule | null; status: SurveyStatus };

export function isArchivedCushionSurvey(survey: CushionSurvey | undefined) {
  return survey?.version === 1 && (survey.kind === "height" || !!survey.basis);
}

export function sameCushionSurveyArea(before: CushionSurvey, after: CushionSurvey) {
  if (before.kind === "plan" && after.kind === "plan") return before.range.every((axis, index) => axis === after.range[index]);
  return before.kind === "height" && after.kind === "height";
}

export function cushionIntersections(range: AxisRange, letters: readonly string[], numbers: readonly string[]) {
  const [a, b, first, last] = range;
  if (letters.indexOf(a) < 0 || letters.indexOf(a) >= letters.indexOf(b) ||
      numbers.indexOf(first) < 0 || numbers.indexOf(first) >= numbers.indexOf(last)) return [];
  return [`${first}/${a}`, `${first}/${b}`, `${last}/${a}`, `${last}/${b}`];
}

const isXY = (value: unknown): value is XY => typeof value === "object" && value !== null &&
  "x" in value && Number.isFinite(value.x) && "y" in value && Number.isFinite(value.y);
const sameXY = (a: XY, b: XY) => a.x === b.x && a.y === b.y;

export const CUSHION_PLAN_METHOD = "ГОСТ Р 58945-2020, п. 5.3.3, табл. В.2";

export function summarizeCushionPlan(survey: Extract<CushionSurvey, {kind: "plan"}>) {
  const { points } = survey;
  const duplicate = points.some((point, index) => points.slice(0, index).some(other =>
    point.id === other.id || sameXY(point.project, other.project) || sameXY(point.actual, other.actual)));
  return {
    filled: points.length,
    duplicate,
    maxX: points.length ? Math.max(...points.map(point => Math.abs(point.dx))) : null,
    maxY: points.length ? Math.max(...points.map(point => Math.abs(point.dy))) : null,
    maxDistance: points.length ? Math.max(...points.map(point => point.distance)) : null
  };
}

export function evaluateCushionPlan(range: AxisRange, ids: string[], readings: PlanReading[], date: string):
  { survey: Extract<CushionSurvey, {kind: "plan"}>; criteria: AcceptanceCriteria; full: boolean } {
  const points: PlanPoint[] = [];
  for (const reading of readings) {
    if (!ids.includes(reading.id) || !isXY(reading.project) || !isXY(reading.actual)) continue;
    const deviation = planDeviation(reading.project.x, reading.project.y, reading.actual.x, reading.actual.y);
    if (!deviation) continue;
    points.push({ ...reading, ...deviation, checks: [], status: "pending" });
  }
  const survey: Extract<CushionSurvey, {kind: "plan"}> =
    { version: 1, kind: "plan", range, points, basis: null, status: "pending" };
  const summary = summarizeCushionPlan(survey);
  const full = ids.length === 4 && summary.filled === ids.length && !summary.duplicate;
  // Completion records the survey without issuing a normative verdict.
  if (full) survey.status = "measured";
  return {
    full,
    survey,
    criteria: { reference: "", confirmed: false, limits: {}, effectiveOn: date }
  };
}

function analyzeCoverage(points: HeightPoint[]): HeightCoverage {
  const unique = new Map<string, HeightPoint>();
  const duplicates: string[] = [];
  for (const point of points) {
    const key = JSON.stringify([point.x, point.y]);
    if (unique.has(key)) duplicates.push(point.id);
    else unique.set(key, point);
  }
  const locations = [...unique.values()];
  // A distant nearest neighbour flags a gap for review, not the actual survey spacing.
  const isolated = locations.length < 2 ? [] : locations.filter(point =>
    !locations.some(other => other !== point && Math.hypot(point.x - other.x, point.y - other.y) <= 50)
  ).map(point => point.id);
  return { distinct: locations.length, duplicates, isolated };
}

export function evaluateCushionHeight(readings: HeightReading[], date: string, savedCriteria?: AcceptanceCriteria):
  { survey: Extract<CushionSurvey, {version: 2}>; criteria: AcceptanceCriteria } {
  const criteria = savedCriteria ?? soilCushionHeightCriteria(date);
  const rule = criteria.rules?.geoHeight ?? null;
  const points: HeightPoint[] = [];
  for (const reading of readings) {
    if (!isXY(reading)) continue;
    const delta = measurementDeltaMm(reading.project, reading.actual);
    if (!Number.isFinite(delta)) continue;
    const verdict = compareMeasurement(0, delta, "geoHeight", criteria);
    points.push({ ...reading, delta, status: verdict === "ok" ? "ok" : verdict === "exceeded" ? "bad" : "pending" });
  }
  // Coordinates alone cannot establish the required site features or accuracy of the survey.
  const status = points.some(point => point.status === "bad") ? "bad" : "pending";
  return { survey: { version: 2, kind: "height", points, coverage: analyzeCoverage(points), rule, status }, criteria };
}
