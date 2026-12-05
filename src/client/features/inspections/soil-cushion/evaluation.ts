import { compareMeasurement, measurementDeltaMm, type AcceptanceCriteria, type AppliedRule } from "../acceptance.js";
import { soilCushionHeightCriteria, validInspectionDate } from "../automatic-rules.js";
import { planDeviation } from "../geodesy/axis-evaluation.js";

export type SurveyStatus = "ok" | "bad" | "pending";
export type AxisRange = [firstLetter: string, lastLetter: string, firstNumber: string, lastNumber: string];
type XY = { x: number; y: number };
export type PlanReading = { id: string; project: XY; actual: XY };
export type HeightReading = { id: string; location: string; project: number; actual: number };
export type HeightSurveyEvidence = { area: string; reference: string; coverageConfirmed: boolean; accuracyMm: number | null };
type Metric = "X" | "Y" | "S" | "axis" | "axis-offset";
export type PlanCriterion = {
  metric: Metric;
  min: number;
  max: number;
  axis?: { start: XY; end: XY };
};
export type ProjectPlan = {
  version: 1;
  range: AxisRange;
  system: string;
  reference: string;
  verification: string;
  minimumCount: number;
  validFrom: string;
  validTo: string | null;
  points: { id: string; project: XY; criteria: PlanCriterion[] }[];
};
type Check = { metric: Metric; delta: number; min: number; max: number; status: SurveyStatus; axis?: PlanCriterion["axis"] };
type PlanPoint = PlanReading & NonNullable<ReturnType<typeof planDeviation>> & { status: SurveyStatus; checks: Check[] };
type HeightPoint = HeightReading & { delta: number; status: SurveyStatus };

export type CushionSurvey =
  | { version: 1; kind: "plan"; range: AxisRange; points: PlanPoint[]; basis: ProjectPlan | null; status: SurveyStatus }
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

function pointStatus(value: number, min: number, max: number): SurveyStatus {
  const result = compareMeasurement(0, value, "value", { confirmed: true, reference: "verified", limits: { value: { min, max } } });
  return result === "ok" ? "ok" : result === "exceeded" ? "bad" : "pending";
}

function surveyStatus(statuses: SurveyStatus[], complete: boolean): SurveyStatus {
  return statuses.includes("bad") ? "bad" : complete && statuses.length > 0 && statuses.every(status => status === "ok") ? "ok" : "pending";
}

const isXY = (value: unknown): value is XY => typeof value === "object" && value !== null &&
  "x" in value && Number.isFinite(value.x) && "y" in value && Number.isFinite(value.y);
const sameXY = (a: XY, b: XY) => a.x === b.x && a.y === b.y;

function validCriterion(raw: unknown): raw is PlanCriterion {
  if (!raw || typeof raw !== "object") return false;
  const { metric, min, max, axis } = raw as PlanCriterion;
  if (!["X", "Y", "S", "axis", "axis-offset"].includes(metric) || !Number.isFinite(min) || !Number.isFinite(max) || min > max) return false;
  if ((metric === "S" || metric === "axis") && min < 0) return false;
  if (metric !== "axis" && metric !== "axis-offset") return axis === undefined;
  return !!axis && isXY(axis.start) && isXY(axis.end) && !sameXY(axis.start, axis.end);
}

export function projectCushionPlan(plans: unknown, range: AxisRange, ids: string[]): ProjectPlan | null {
  if (!Array.isArray(plans) || ids.length !== 4) return null;
  const candidates = plans.filter((item): item is ProjectPlan => item?.version === 1 &&
    Array.isArray(item.range) && item.range.length === 4 && range.every((axis, i) => axis === item.range[i]));
  if (candidates.length !== 1) return null;
  const plan = candidates[0];
  if (!plan || typeof plan.system !== "string" || !plan.system.trim() || typeof plan.reference !== "string" || !plan.reference.trim() ||
      typeof plan.verification !== "string" || !validInspectionDate(plan.validFrom) ||
      (plan.validTo !== null && (!validInspectionDate(plan.validTo) || plan.validTo < plan.validFrom)) || !Number.isInteger(plan.minimumCount) || plan.minimumCount < 4 || !Array.isArray(plan.points) || plan.points.length !== ids.length ||
      !ids.every(id => plan.points.some(point => point?.id === id && isXY(point.project) &&
        Array.isArray(point.criteria) && point.criteria.length <= 8 && point.criteria.every(validCriterion)))) return null;
  return {
    version: 1, range, system: plan.system.trim(), reference: plan.reference.trim(),
    verification: plan.verification.trim(), minimumCount: plan.minimumCount, validFrom: plan.validFrom, validTo: plan.validTo,
    points: plan.points.map(({ id, project: { x, y }, criteria }) => ({
      id, project: { x, y }, criteria: criteria.map(({ metric, min, max, axis }) => ({
        metric, min, max, ...(axis ? { axis: { start: { x: axis.start.x, y: axis.start.y }, end: { x: axis.end.x, y: axis.end.y } } } : {})
      }))
    }))
  };
}

function checkMetric(criterion: PlanCriterion, reading: PlanReading, deviation: NonNullable<ReturnType<typeof planDeviation>>) {
  const { metric, min, max, axis } = criterion;
  let delta = metric === "X" ? deviation.dx : metric === "Y" ? deviation.dy : deviation.distance;
  if (axis) {
    const vx = axis.end.x - axis.start.x;
    const vy = axis.end.y - axis.start.y;
    const length = Math.hypot(vx, vy);
    const vector = metric === "axis" ? planDeviation(axis.start.x, axis.start.y, reading.actual.x, reading.actual.y) : deviation;
    const signedNormal = vector && Number.isFinite(length) ? (vx / length) * vector.dy - (vy / length) * vector.dx : NaN;
    delta = metric === "axis" ? Math.abs(signedNormal) : signedNormal;
  }
  return { ...criterion, delta, status: pointStatus(delta, min, max) };
}

export function evaluateCushionPlan(range: AxisRange, ids: string[], readings: PlanReading[], basis: ProjectPlan | null, full: boolean): CushionSurvey & { kind: "plan" } {
  const points: PlanPoint[] = [];
  for (const reading of readings) {
    if (!ids.includes(reading.id) || !isXY(reading.project) || !isXY(reading.actual)) continue;
    const deviation = planDeviation(reading.project.x, reading.project.y, reading.actual.x, reading.actual.y);
    if (!deviation) continue;
    const design = basis?.points.find(point => point.id === reading.id && sameXY(point.project, reading.project));
    const checks = design?.criteria.map(criterion => checkMetric(criterion, reading, deviation)) ?? [];
    points.push({ ...reading, ...deviation, checks, status: surveyStatus(checks.map(check => check.status), true) });
  }
  const unique = new Set(points.map(point => point.id)).size === ids.length &&
    points.every((point, index) => !points.slice(0, index).some(other =>
      sameXY(point.project, other.project) || sameXY(point.actual, other.actual)));
  return { version: 1, kind: "plan", range, points, basis,
    status: surveyStatus(points.map(point => point.status), full && !!basis?.verification.trim() && unique && points.length >= basis.minimumCount && points.length === 4) };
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
