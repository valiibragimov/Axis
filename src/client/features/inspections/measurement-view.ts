import { t } from "../../shared/i18n/index.js";
import { escapeHtml } from "../../utils.js";

interface MeasurementView {
  name: string;
  project: number | null | undefined;
  actual: number | null | undefined;
  delta: string | number;
  limit: string;
  status: string;
  verdict?: string;
}

/** Display evaluated millimetre readings, including missing values, without inferring acceptance. */
export function measurementHtml({ name, project, actual, delta, limit, status, verdict }: MeasurementView) {
  const cell = (label: string, value: string | number | null | undefined) =>
    '<span><small>' + escapeHtml(label) + '</small><strong>' + escapeHtml(String(value ?? "—")) + '</strong></span>';
  const tone = status === "exceeded" ? " is-exceeded" : status === "ok" ? " is-ok" : "";
  return '<div class="reading' + tone + '"><div class="reading-head"><strong>' + escapeHtml(name) +
    '</strong><span>' + escapeHtml(t("form_mm")) + '</span></div><div class="reading-values">' +
    cell(t("dimension_design"), project) + cell(t("dimension_actual"), actual) + cell("Δ", delta) +
    '</div><div class="reading-basis">' + escapeHtml(limit) + '</div>' +
    (verdict ? '<strong class="reading-verdict">' + escapeHtml(verdict) + '</strong>' : "") + '</div>';
}
