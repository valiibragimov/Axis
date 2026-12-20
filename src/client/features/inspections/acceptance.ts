export interface AcceptanceCriteria {
  schemaVersion?: 2;
  context?: Record<string, string>;
  rules?: Record<string, AppliedRule>;
  projectCriteria?: Record<string, ProjectCriterion>;
  missing?: string[];
  reference: string;
  confirmed: boolean;
  normativeRule?: string;
  effectiveOn?: string;
  hoopsSectionMm?: number;
  coverSectionMm?: number;
  limits: Record<string, { min: number | null; max: number | null }>;
}

export interface ProjectCriterion {
  min: number | null;
  max: number | null;
  reference: string;
  confirmed: boolean;
}

export interface AppliedRule {
  id: string;
  version: string;
  kind: "normative" | "project";
  parameter: string;
  unit: string;
  reference: string;
  validFrom: string;
  validTo: string | null;
  document?: string;
  revision?: string;
  min: number | null;
  max: number | null;
  formula?: "section-v1" | "spacing-v1" | "hoops-v1" | "cover-v1";
  method: string;
  minimumCount: number;
  conditions: Record<string, string>;
}

export function measurementNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim().replace(",", ".");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

/** Subtract decimal readings before scaling, including at large geodetic coordinates. */
export function measurementDeltaMm(project: number, actual: number) {
  if (!Number.isFinite(project) || !Number.isFinite(actual)) return NaN;
  const decimal = (value: number) => {
    const [significand = "0", exponent = "0"] = String(value).split("e");
    const [whole = "0", fraction = ""] = significand.split(".");
    return { digits: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
  };
  const p = decimal(project), a = decimal(actual);
  const exponent = Math.min(p.exponent, a.exponent);
  const diff = (a.digits * 10n ** BigInt(a.exponent - exponent)) - (p.digits * 10n ** BigInt(p.exponent - exponent));
  return Number(`${diff}e${exponent + 3}`);
}

export function confirmedMeasurementLimit(criteria: AcceptanceCriteria | null | undefined, key: string) {
  const limits = criteria?.limits?.[key];
  if (!criteria?.confirmed || typeof criteria.reference !== "string" || !criteria.reference.trim() || limits?.min == null || limits.max == null ||
      !Number.isFinite(limits.min) || !Number.isFinite(limits.max) || limits.min > limits.max) return null;
  return { min: limits.min, max: limits.max };
}

/** Limits are signed deviations in mm, explicitly supplied for this inspection. */
export function compareMeasurement(project: unknown, actual: unknown, key: string, criteria?: AcceptanceCriteria | null) {
  const design = measurementNumber(project);
  const measured = measurementNumber(actual);
  if (design == null || measured == null) return "incomplete" as const;
  const limits = confirmedMeasurementLimit(criteria, key);
  if (!limits) return "unverified" as const;
  const delta = measured - design;
  return delta >= limits.min - 1e-7 && delta <= limits.max + 1e-7 ? "ok" as const : "exceeded" as const;
}

/** Physical dimensions, bar spacing and cover must be strictly positive. */
export function comparePhysicalMeasurement(project: unknown, actual: unknown, key: string, criteria?: AcceptanceCriteria | null) {
  const p = measurementNumber(project), a = measurementNumber(actual);
  return p == null || a == null || p <= 0 || a <= 0 ? "incomplete" as const : compareMeasurement(p, a, key, criteria);
}

export function summarizeMeasurements(results: Array<ReturnType<typeof compareMeasurement>>) {
  const status = results.includes("exceeded") ? "exceeded" : results.length > 0 && results.every(result => result === "ok") ? "ok" : "empty";
  const hasIncompleteMeasurements = results.length === 0 || results.some(result => result === "incomplete" || result === "unverified");
  const hasUnverifiedMeasurements = results.includes("unverified");
  return { status, hasIncompleteMeasurements, hasUnverifiedMeasurements, summaryText: status === "ok" ? "в норме" : status === "exceeded" ? hasIncompleteMeasurements ? "превышено; проверка неполна или не подтверждена" : "превышено" : hasUnverifiedMeasurements ? "Нет применимого допуска" : "Недостаточно измерений" } as const;
}
