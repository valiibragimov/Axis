import { t } from "../../../shared/i18n/index.js";
import { evaluateStrengthCheck } from "./evaluation.js";
import type { StrengthCheckRecord } from "./types.js";

export function strengthResultText(check: StrengthCheckRecord) {
  const result = evaluateStrengthCheck(check);
  if (!result.applicable) return t("inspection_not_applicable");
  if (!result.hasActual || !result.hasRequiredData) return t("inspection_strength_measurements_missing");
  const verdict = result.isCompliant == null ? t("inspection_strength_pending")
    : [t(result.isCompliant ? "engineering_conforms" : "engineering_nonconforms"), check.assessment?.reference].join(" · ");
  return [result.actual + " " + t("strength_mpa"), verdict].join(" · ");
}
