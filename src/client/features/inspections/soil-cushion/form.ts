import { t } from "../../../shared/i18n/index.js";
import { defaultNumbers, defaultRusLetters } from "../../../utils.js";
import { getInspectionMode } from "../inspection-form.js";
import { measurementNumber } from "../acceptance.js";
import { localInspectionDate } from "../normative-rules.js";
import type { GeodesyNodeRecord } from "../geodesy/types.js";
import {
  CUSHION_PLAN_METHOD, cushionIntersections, evaluateCushionHeight, evaluateCushionPlan,
  type AxisRange, type CushionSurvey, type HeightReading, type PlanReading, type SurveyStatus
} from "./evaluation.js";

const panel = () => document.getElementById("geoCushion")!;
const root = () => document.getElementById("geo")!;
const scope = () => root().dataset.surveyMode;
const selectors = () => Array.from(panel().querySelectorAll<HTMLSelectElement>("[data-cushion-axis]"));
const currentRange = (): AxisRange => {
  const values = selectors().map(select => select.value);
  return [values[0], values[1], values[2], values[3]];
};
const intersections = () => cushionIntersections(currentRange(), defaultRusLetters, defaultNumbers);
const input = (parent: HTMLElement, key: string) => parent.querySelector<HTMLInputElement>(`[name="${key}"]`)!;
const numeric = (element: HTMLInputElement) => /^[-+]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/u.test(element.value.trim())
  ? measurementNumber(element.value) : null;
const verdict = (status: SurveyStatus) => t(status === "ok" ? "engineering_conforms" :
  status === "bad" ? "engineering_nonconforms" : "cushion_pending");

let restored: GeodesyNodeRecord | undefined;
let heightIndex = 0;

function field(group: HTMLElement, name: string, key: string, value: string | number = "", actual = false) {
  const label = document.createElement("label");
  const caption = document.createElement("span");
  caption.dataset.i18n = key;
  caption.textContent = t(key);
  const control = document.createElement("input");
  control.name = name;
  control.value = String(value);
  control.maxLength = name === "location" ? 160 : 32;
  if (name !== "location") control.inputMode = "decimal";
  if (actual) control.dataset.side = "actual";
  label.append(caption, control);
  group.append(label);
}

function row(container: HTMLElement, pointId: string) {
  const group = document.createElement("article");
  group.className = "card cushion-point";
  group.dataset.point = pointId;
  const heading = document.createElement("h4");
  heading.className = "card-title";
  heading.textContent = pointId;
  const fields = document.createElement("div");
  fields.className = "cushion-fields";
  const result = document.createElement("div");
  result.className = "cushion-point-result";
  result.dataset.pointResult = "";
  result.hidden = true;
  group.append(heading, fields, result);
  container.append(group);
  return { group, fields };
}

const planRows = () => document.getElementById("geoCushionPlanRows")!;
const heightRows = () => document.getElementById("geoCushionHeightRows")!;

function renderPlanRows(points: PlanReading[] = []) {
  planRows().replaceChildren();
  for (const id of intersections()) {
    const { fields } = row(planRows(), id);
    const point = points.find(candidate => candidate.id === id);
    field(fields, "projectX", "cushion_project_x", point?.project.x);
    field(fields, "actualX", "cushion_actual_x", point?.actual.x, true);
    field(fields, "projectY", "cushion_project_y", point?.project.y);
    field(fields, "actualY", "cushion_actual_y", point?.actual.y, true);
  }
  planRows().hidden = planRows().childElementCount === 0;
  document.getElementById("geoCushionRangeHint")!.hidden = !planRows().hidden;
}

function addHeightRow(point?: HeightReading) {
  const id = point?.id ?? `H${heightIndex + 1}`;
  heightIndex = Math.max(heightIndex + 1, Number(id.slice(1)) || 0);
  const { group, fields } = row(heightRows(), id);
  field(fields, "projectH", "cushion_project_h", point?.project);
  field(fields, "actualH", "cushion_actual_h", point?.actual, true);
  field(fields, "location", "cushion_location", point?.location);
  if (heightIndex > 2) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn-secondary";
    remove.dataset.remove = "";
    remove.dataset.i18n = "cushion_remove";
    remove.textContent = t("cushion_remove");
    remove.setAttribute("aria-label", `${t("cushion_remove")} ${id}`);
    remove.addEventListener("click", () => { group.remove(); input(panel(), "coverage").checked = false; preview(); });
    group.append(remove);
  }
}

function historicPlan(record: GeodesyNodeRecord | undefined) {
  const survey = record?.cushionSurvey;
  return survey?.kind === "plan" && survey.basis ? survey : null;
}

function evaluate() {
  const snapshot = getInspectionMode("geo") === "edit" ? restored : undefined;
  const date = snapshot?.acceptanceCriteria?.effectiveOn ?? localInspectionDate();
  if (scope() === "cushion-plan") {
    const range = currentRange();
    const ids = intersections();
    const points = Array.from(planRows().querySelectorAll<HTMLElement>("[data-point]")).flatMap(row => {
      const px = numeric(input(row, "projectX")), py = numeric(input(row, "projectY"));
      const ax = numeric(input(row, "actualX")), ay = numeric(input(row, "actualY"));
      return px == null || py == null || ax == null || ay == null ? [] :
        [{ id: row.dataset.point!, project: { x: px, y: py }, actual: { x: ax, y: ay } }];
    });
    return evaluateCushionPlan(range, ids, points, historicPlan(snapshot) ? localInspectionDate() : date);
  }
  const points = Array.from(heightRows().querySelectorAll<HTMLElement>("[data-point]")).flatMap(row => {
    const project = numeric(input(row, "projectH")), actual = numeric(input(row, "actualH"));
    return project == null || actual == null ? [] : [{ id: row.dataset.point!, project, actual, location: input(row, "location").value.trim() }];
  });
  const full = points.length >= 2 && points.length === heightRows().childElementCount;
  const evidence = { area: input(panel(), "surveyArea").value.trim(), reference: input(panel(), "surveyEvidence").value.trim(), accuracyMm: numeric(input(panel(), "accuracyMm")),
    coverageConfirmed: input(panel(), "coverage").checked };
  const evaluated = evaluateCushionHeight(points, evidence, date, full, snapshot?.cushionSurvey?.kind === "height" ? snapshot.acceptanceCriteria : undefined);
  const validAccuracy = !input(panel(), "accuracyMm").value.trim() || (evidence.accuracyMm != null && evidence.accuracyMm > 0);
  return { ...evaluated, full: full && validAccuracy };
}

function signed(delta: number) {
  return `${delta > 0 ? "+" : ""}${delta.toFixed(2)} ${t("form_mm")}`;
}

function metrics(survey: CushionSurvey, id: string): Array<[string, string]> {
  if (survey.kind === "plan") {
    const point = survey.points.find(candidate => candidate.id === id);
    return point ? [["ΔX", signed(point.dx)], ["ΔY", signed(point.dy)], ["ΔS", `${point.distance.toFixed(2)} ${t("form_mm")}`]] : [];
  }
  const point = survey.points.find(candidate => candidate.id === id);
  return point ? [["ΔH", signed(point.delta)]] : [];
}

function limitText(survey: CushionSurvey, id: string) {
  if (survey.kind === "plan") {
    const point = survey.points.find(candidate => candidate.id === id);
    return point?.checks.map(check => {
      const label = check.metric === "axis" ? t("cushion_axis_distance") :
        check.metric === "axis-offset" ? t("cushion_axis_normal") : `Δ${check.metric}`;
      return `${label} ${signed(check.delta)} [${check.min}; ${check.max}] · ${verdict(check.status)}`;
    }).join(" · ") || "";
  }
  return survey.rule ? `±${survey.rule.max} ${t("form_mm")}` : "";
}

export function cushionSectionResult(survey: CushionSurvey) {
  const label = t("cushion_area_result");
  if (survey.kind === "plan") {
    return survey.basis ? `${label} — ${verdict(survey.status)} · ${survey.basis.reference}` :
      `${label} — ${t("cushion_no_plan_limit")} · ${t("cushion_method")} ${CUSHION_PLAN_METHOD}`;
  }
  const coverage = `${survey.points.length} / ${survey.rule?.minimumCount ?? 10} ${t("cushion_measurements")}`;
  const rule = survey.rule ? ` · ±${survey.rule.max} ${t("form_mm")} · ${survey.rule.reference}` : "";
  return `${label} — ${verdict(survey.status)} · ${coverage}${rule}`;
}

function tag(status: SurveyStatus) {
  const badge = document.createElement("span");
  badge.className = `tag ${status === "pending" ? "" : status}`;
  badge.textContent = verdict(status);
  return badge;
}

function renderPointResult(element: HTMLElement, survey: CushionSurvey, id: string) {
  const values = metrics(survey, id);
  element.hidden = values.length === 0;
  element.replaceChildren();
  if (!values.length) return;
  const list = document.createElement("dl");
  list.className = "cushion-deviations";
  for (const [label, value] of values) {
    const metric = document.createElement("div");
    const term = document.createElement("dt");
    term.textContent = label;
    const deviation = document.createElement("dd");
    deviation.textContent = value;
    metric.append(term, deviation);
    list.append(metric);
  }
  element.append(list);
  if (survey.kind === "height" || survey.basis) {
    const point = survey.points.find(candidate => candidate.id === id);
    if (point) element.append(tag(point.status));
    const limit = limitText(survey, id);
    if (limit) {
      const basis = document.createElement("small");
      basis.textContent = limit;
      element.append(basis);
    }
  }
}

function preview() {
  const mode = scope();
  if (mode !== "cushion-plan" && mode !== "cushion-height") return;
  const historical = mode === "cushion-plan" && getInspectionMode("geo") === "edit" ? historicPlan(restored) : null;
  presentCushionResult(historical ?? evaluate().survey);
}

export function presentCushionResult(survey: CushionSurvey) {
  const rows = survey.kind === "plan" ? planRows() : heightRows();
  for (const element of rows.querySelectorAll<HTMLElement>("[data-point-result]")) {
    renderPointResult(element, survey, element.closest<HTMLElement>("[data-point]")?.dataset.point ?? "");
  }
  const result = document.getElementById("geoCushionPreview")!;
  result.className = `result cushion-conclusion ${survey.status === "ok" ? "ok" : survey.status === "bad" ? "not-ok" : ""}`;
  result.textContent = cushionSectionResult(survey);
}

export function refreshCushionMode() {
  const plan = scope() === "cushion-plan", height = scope() === "cushion-height";
  panel().hidden = !plan && !height;
  document.getElementById("geoCushionPlan")!.hidden = !plan;
  document.getElementById("geoCushionHeight")!.hidden = !height;
  preview();
}

export function restoreCushionSurvey(record?: GeodesyNodeRecord) {
  if (!panel()) return;
  restored = record?.cushionSurvey?.version === 1 ? record : undefined;
  const survey = restored?.cushionSurvey;
  selectors().forEach((select, index) => { select.value = survey?.kind === "plan" ? survey.range[index] : ""; });
  renderPlanRows(survey?.kind === "plan" ? survey.points : []);
  heightRows().replaceChildren();
  heightIndex = 0;
  if (survey?.kind === "height") survey.points.forEach(addHeightRow);
  else { addHeightRow(); addHeightRow(); }
  input(panel(), "surveyArea").value = survey?.kind === "height" ? survey.evidence.area : "";
  input(panel(), "surveyEvidence").value = survey?.kind === "height" ? survey.evidence.reference : "";
  input(panel(), "accuracyMm").value = survey?.kind === "height" ? String(survey.evidence.accuracyMm ?? "") : "";
  input(panel(), "coverage").checked = survey?.kind === "height" && survey.evidence.coverageConfirmed;
}

export function mountCushionSurvey() {
  selectors().forEach((select, index) => {
    const choices = index < 2 ? defaultRusLetters : defaultNumbers;
    select.replaceChildren(new Option("—", ""), ...choices.map(choice => new Option(choice, choice)));
  });
  restoreCushionSurvey();
  panel().addEventListener("change", event => {
    if (event.target instanceof HTMLSelectElement && event.target.hasAttribute("data-cushion-axis")) {
      restored = undefined;
      renderPlanRows();
    }
    preview();
  });
  panel().addEventListener("input", event => {
    if (scope() === "cushion-plan" && historicPlan(restored)) restored = undefined;
    const coverage = input(panel(), "coverage");
    if (scope() === "cushion-height" && event.target !== coverage) coverage.checked = false;
    preview();
  });
  root().addEventListener("inspection-repeat", () => { restored = undefined; preview(); });
  document.getElementById("btnAddCushionHeight")!.addEventListener("click", () => {
    addHeightRow();
    input(panel(), "coverage").checked = false;
    heightRows().querySelector<HTMLElement>("[data-point]:last-child input")?.focus();
    preview();
  });
  document.addEventListener("app:language-changed", preview);
}

export function readCushionSurvey(): GeodesyNodeRecord | null {
  const { survey, criteria, full } = evaluate();
  if (!full) return null;
  const pointLabel = survey.kind === "plan" ? survey.points.map(point => point.id).join(" · ") : (survey.evidence.area || t("cushion_top"));
  const lines = survey.points.map(point => [point.id, ...metrics(survey, point.id).map(([label, value]) => `${label} ${value}`),
    survey.kind === "height" ? verdict(point.status) : ""].filter(Boolean).join(" · "));
  if (survey.kind === "height" && survey.evidence.reference) {
    lines.push(`${survey.evidence.reference} · ${t("cushion_accuracy")} ${survey.evidence.accuracyMm ?? "—"}`);
  }
  return { surveyMode: survey.kind === "plan" ? "cushion-plan" : "cushion-height", cushionSurvey: survey,
    measurementScope: survey.kind === "plan" ? "coordinates" : "height", pointLabel, acceptanceCriteria: criteria,
    status: survey.status, dataStatus: "checked", summaryText: [cushionSectionResult(survey), ...lines].join(" | ") };
}
