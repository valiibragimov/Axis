import { compareMeasurement, measurementDeltaMm, type AcceptanceCriteria, type AppliedRule } from "../acceptance.js";
import { soilCushionHeightCriteria } from "../automatic-rules.js";
import { planDeviation } from "../geodesy/axis-evaluation.js";

export type SurveyStatus = "ok" | "bad" | "pending";
export type AxisRange = [firstLetter: string, lastLetter: string, firstNumber: string, lastNumber: string];
type XY = { x: number; y: number };
export type PlanReading = { id: string; project: XY; actual: XY };
export type HeightReading = { id: string; location: string; project: number; actual: number };
export type HeightSurveyEvidence = { area: string; reference: string; coverageConfirmed: boolean; accuracyMm: number | null };
type Metric = "X" | "Y" | "S" | "axis" | "axis-offset";
type PlanCheck = { metric: Metric; delta: number; min: number; max: number; status: SurveyStatus };
type PlanPoint = PlanReading & NonNullable<ReturnType<typeof planDeviation>> & { status: SurveyStatus; checks: PlanCheck[] };
type HeightPoint = HeightReading & { delta: number; status: SurveyStatus };

export type CushionSurvey =
  | { version: 1; kind: "plan"; range: AxisRange; points: PlanPoint[]; basis: { reference: string } | null; status: SurveyStatus }
  | { version: 1; kind: "height"; points: HeightPoint[]; evidence: HeightSurveyEvidence; rule: AppliedRule | null; status: SurveyStatus };

export function sameCushionSurveyArea(before: CushionSurvey, after: CushionSurvey) {
  if (before.kind === "plan" && after.kind === "plan") return before.range.every((axis, index) => axis === after.range[index]);
  if (before.kind === "height" && after.kind === "height") {
    return !before.evidence.area || before.evidence.area.trim().toUpperCase() === after.evidence.area.trim().toUpperCase();
  }
  return false;
}

export function cushionIntersections(range: AxisRange, letters: readonly string[], numbers: readonly string[]) {
  const [a, b, first, last] = range;
  if (letters.indexOf(a) < 0 || letters.indexOf(a) >= letters.indexOf(b) ||
      numbers.indexOf(first) < 0 || numbers.indexOf(first) >= numbers.indexOf(last)) return [];
  return [`${first}/${a}`, `${first}/${b}`, `${last}/${a}`, `${last}/${b}`];
}

function surveyStatus(statuses: SurveyStatus[], complete: boolean): SurveyStatus {
  return statuses.includes("bad") ? "bad" : complete && statuses.length > 0 && statuses.every(status => status === "ok") ? "ok" : "pending";
}

const isXY = (value: unknown): value is XY => typeof value === "object" && value !== null &&
  "x" in value && Number.isFinite(value.x) && "y" in value && Number.isFinite(value.y);
const sameXY = (a: XY, b: XY) => a.x === b.x && a.y === b.y;

export const CUSHION_PLAN_METHOD = "ГОСТ Р 58945-2020, п. 5.3.3, прил. В";

export function evaluateCushionPlan(range: AxisRange, ids: string[], readings: PlanReading[], date: string):
  { survey: Extract<CushionSurvey, {kind: "plan"}>; criteria: AcceptanceCriteria; full: boolean } {
  const points: PlanPoint[] = [];
  for (const reading of readings) {
    if (!ids.includes(reading.id) || !isXY(reading.project) || !isXY(reading.actual)) continue;
    const deviation = planDeviation(reading.project.x, reading.project.y, reading.actual.x, reading.actual.y);
    if (!deviation) continue;
    points.push({ ...reading, ...deviation, checks: [], status: "pending" });
  }
  const full = ids.length === 4 && points.length === ids.length && new Set(points.map(point => point.id)).size === ids.length &&
    points.every((point, index) => !points.slice(0, index).some(other =>
      sameXY(point.project, other.project) || sameXY(point.actual, other.actual)));
  // The method determines deviations. The reviewed standards establish no X, Y or resultant acceptance limit here.
  return {
    full,
    survey: { version: 1, kind: "plan", range, points, basis: null, status: "pending" },
    criteria: { reference: "", confirmed: false, limits: {}, effectiveOn: date }
  };
}

export function evaluateCushionHeight(readings: HeightReading[], evidence: HeightSurveyEvidence, date: string, full: boolean,
  savedCriteria?: AcceptanceCriteria): { survey: CushionSurvey & { kind: "height" }; criteria: AcceptanceCriteria } {
  const criteria = savedCriteria ?? soilCushionHeightCriteria(date);
  const rule = criteria.rules?.geoHeight ?? null;
  const points: HeightPoint[] = [];
  for (const reading of readings) {
    const delta = measurementDeltaMm(reading.project, reading.actual);
    if (!Number.isFinite(delta)) continue;
    const verdict = compareMeasurement(0, delta, "geoHeight", criteria);
    points.push({ ...reading, delta, status: verdict === "ok" ? "ok" : verdict === "exceeded" ? "bad" : "pending" });
  }
  const locations = new Set(points.map(point => point.location.trim().replace(/\s+/gu, " ").toUpperCase()).filter(Boolean));
  const complete = full && !!rule && points.length >= rule.minimumCount && locations.size === points.length &&
    evidence.coverageConfirmed && !!evidence.area.trim() && !!evidence.reference.trim() && evidence.accuracyMm != null &&
    evidence.accuracyMm > 0 && evidence.accuracyMm <= 10;
  return { survey: { version: 1, kind: "height", points, rule, evidence,
    status: surveyStatus(points.map(point => point.status), complete) }, criteria };
}
