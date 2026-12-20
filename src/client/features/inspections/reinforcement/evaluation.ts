import { parameterCriteria } from "../automatic-rules.js";
import { reinforcementMeasurementCriteria } from "../normative-rules.js";
import { getConstructionModuleBehavior, normalizeConstructionKey } from "../../../app/construction.js";
import { type AcceptanceCriteria, comparePhysicalMeasurement, measurementNumber, summarizeMeasurements } from "../acceptance.js";
import { getInspectionStatus } from "../../../app/inspection-registry.js";
import type {
  ReinforcementCheckRecord,
  ReinforcementEvaluation,
  ReinforcementJournalPayload,
  ReinforcementMeasurements
} from "./types.js";

const measurementCriteria: typeof reinforcementMeasurementCriteria = (criteria, key, design) => criteria?.schemaVersion === 2 ? parameterCriteria(criteria, key, design) : reinforcementMeasurementCriteria(criteria, key, design);


export function isStrictMeasurementMatch(
  project: unknown,
  actual: unknown
) {
  const projectValue = measurementNumber(project);
  const actualValue = measurementNumber(actual);
  if (projectValue == null || actualValue == null) return null;
  return Math.abs(actualValue - projectValue) === 0;
}

export function isMeasurementWithinTolerance(
  project: unknown,
  actual: unknown,
  tolerance: number
) {
  const projectValue = measurementNumber(project);
  const actualValue = measurementNumber(actual);
  if (projectValue == null || actualValue == null) return null;
  return Math.abs(actualValue - projectValue) <= tolerance;
}

export function reinforcementScope(check: ReinforcementCheckRecord) {
  return {
    includeHoops: !!check.columns || !!check.beams || getConstructionModuleBehavior(check.construction, "reinforcement", check.constructionSubtype || "", check.constructionPileElement || "").showReinforcementHoopsStep === true,
    includeStep: !(check.construction === "pile_grillage" && check.constructionPileElement === "pile")
  };
}

export function reinforcementReadings(item: ReinforcementMeasurements, criteria: AcceptanceCriteria | null | undefined,
  { includeHoops, includeStep }: ReturnType<typeof reinforcementScope>) {
  const fields = [
    ["Диаметр арматуры", "projDia", "factDia", "diameter"],
    ["Шаг арматуры", "projStep", "factStep", "step"],
    ["Защитный слой", "projCover", "factCover", "cover"],
    ["Шаг хомутов", "projHoopsStep", "factHoopsStep", "hoopsStep"]
  ] as const;
  return fields.filter(([, , , key]) => (includeHoops || key !== "hoopsStep") && (includeStep || key !== "step"))
    .map(([name, project, actual, key]) => {
      const p = measurementNumber(item[project]), a = measurementNumber(item[actual]);
      const basis = measurementCriteria(criteria, key, p);
      const verdict = key === "diameter" ? p == null || a == null || p <= 0 || a <= 0 ? "incomplete" as const :
        p === a ? "ok" as const : "exceeded" as const : comparePhysicalMeasurement(p, a, key, basis);
      return { name, key, p, a, basis, verdict };
    });
}

export function evaluateReinforcementCheck(check: ReinforcementCheckRecord): ReinforcementEvaluation {
  const applicability = getInspectionStatus(normalizeConstructionKey(check.construction || check.constructionType, ""), "reinforcement", check.constructionSubtype || "", check.constructionPileElement || "");
  if (applicability !== "object") return { ...summarizeMeasurements([]), hasAnyData: false, hasRequiredData: false, allOk: false };
  const items = check.columns || check.beams || check.walls || [check];
  const scope = reinforcementScope(check);
  const results = items.flatMap(item => reinforcementReadings(item, check.acceptanceCriteria, scope).map(reading => reading.verdict));
  const result = summarizeMeasurements(results);
  return { ...result, hasAnyData: results.some(value => value !== "incomplete"),
    hasRequiredData: results.length > 0 && !results.includes("incomplete"), allOk: result.status === "ok" };
}

function appendJournalDifferences(details: string[], measurements: ReinforcementMeasurements, check: ReinforcementCheckRecord) {
  for (const { name, key, p, a, basis, verdict } of reinforcementReadings(measurements, check.acceptanceCriteria, reinforcementScope(check))) {
    if (verdict !== "exceeded" || a == null || p == null) continue;
    const limit = key === "diameter" ? null : basis?.limits[key];
    const reference = limit ? ` · ${limit.min} … ${limit.max} мм · ${basis?.reference}` : "";
    const label = key === "diameter" ? "Диаметр" : key === "step" ? "Шаг" : name;
    details.push(`${label}: ${p}→${a} мм · Δ ${Number((a - p).toFixed(6))} мм${reference}`);
  }
}

export function buildReinforcementJournalPayload(
  check: ReinforcementCheckRecord,
  sourceId?: string
): ReinforcementJournalPayload {
  const evaluation = evaluateReinforcementCheck(check);
  const context = [
    check.floor ? `Этаж ${check.floor}` : "",
    check.stairName || "",
    check.location || ""
  ].filter(Boolean).join(", ") || "Армирование";
  const details: string[] = [];
  (check.columns || check.beams || check.walls || [check]).forEach(item => appendJournalDifferences(details, item, check));
  return {
    evaluationSchemaVersion: 2,
    module: "Армирование",
    status: evaluation.status === "ok" ? "ok" : evaluation.status === "empty" ? "pending" : "exceeded",
    context,
    details: details.join("; ") ||
      evaluation.summaryText ||
      "Проверка армирования",
    construction: String(check.construction || ""),
    ...(sourceId ? { sourceId } : {})
  };
}
