import { t } from "../../../shared/i18n/index.js";
import { defaultNumbers, defaultRusLetters } from "../../../utils.js";
import { getInspectionMode } from "../inspection-form.js";
import { measurementNumber } from "../acceptance.js";
import { localInspectionDate } from "../normative-rules.js";
import type { GeodesyNodeRecord } from "../geodesy/types.js";
import {
  CUSHION_PLAN_METHOD, cushionIntersections, evaluateCushionHeight, evaluateCushionPlan, isArchivedCushionSurvey, summarizeCushionPlan,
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
  control.maxLength = 32;
  control.inputMode = "decimal";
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

function addHeightRow(point?: Pick<HeightReading, 'id' | 'project' | 'actual'> & Partial<Pick<HeightReading, 'x' | 'y'>>) {
  const id = point?.id ?? `H${heightIndex + 1}`;
  heightIndex = Math.max(heightIndex + 1, Number(id.slice(1)) || 0);
  const { group, fields } = row(heightRows(), id);
  field(fields, "x", "cushion_x", point?.x);
  field(fields, "y", "cushion_y", point?.y);
  field(fields, "projectH", "cushion_project_h", point?.project);
  field(fields, "actualH", "cushion_actual_h", point?.actual, true);
  if (heightIndex > 2) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn-secondary";
    remove.dataset.remove = "";
    remove.dataset.i18n = "cushion_remove";
    remove.textContent = t("cushion_remove");
    remove.setAttribute("aria-label", `${t("cushion_remove")} ${id}`);
    remove.addEventListener("click", () => { group.remove(); preview(); });
    group.append(remove);
  }
}

function evaluate() {
  const snapshot = getInspectionMode("geo") === "edit" ? restored : undefined;
  const archived = isArchivedCushionSurvey(snapshot?.cushionSurvey);
  const date = (!archived && snapshot?.acceptanceCriteria?.effectiveOn) || localInspectionDate();
  if (scope() === "cushion-plan") {
    const range = currentRange();
    const ids = intersections();
    const points = Array.from(planRows().querySelectorAll<HTMLElement>("[data-point]")).flatMap(row => {
      const px = numeric(input(row, "projectX")), py = numeric(input(row, "projectY"));
      const ax = numeric(input(row, "actualX")), ay = numeric(input(row, "actualY"));
      return px == null || py == null || ax == null || ay == null ? [] :
        [{ id: row.dataset.point!, project: { x: px, y: py }, actual: { x: ax, y: ay } }];
    });
    return evaluateCushionPlan(range, ids, points, date);
  }
  const points = Array.from(heightRows().querySelectorAll<HTMLElement>("[data-point]")).flatMap(row => {
    const x = numeric(input(row, "x")), y = numeric(input(row, "y"));
    const project = numeric(input(row, "projectH")), actual = numeric(input(row, "actualH"));
    return x == null || y == null || project == null || actual == null ? [] :
      [{ id: row.dataset.point!, x, y, project, actual }];
  });
  const result = evaluateCushionHeight(points, date, !archived && snapshot?.cushionSurvey?.kind === "height" ? snapshot.acceptanceCriteria : undefined);
  const full = result.survey.points.length >= 2 && result.survey.points.length === heightRows().childElementCount;
  return { ...result, full };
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

function planResult(survey: Extract<CushionSurvey, {kind: "plan"}>) {
  const { filled, duplicate, maxX, maxY, maxDistance } = summarizeCushionPlan(survey);
  const mm = (value: number | null) => value === null ? "—" : `${value.toFixed(2)} ${t("form_mm")}`;
  return {
    status: t(survey.status === "measured" ? "inspection_measured" : "cushion_plan_incomplete"),
    metrics: [[t("cushion_plan_points"), `${filled}/4`], ["max |ΔX|", mm(maxX)], ["max |ΔY|", mm(maxY)], ["max ΔS", mm(maxDistance)]] as Array<[string, string]>,
    warning: duplicate ? t("cushion_plan_duplicate") : ""
  };
}

export function cushionSectionResult(survey: CushionSurvey) {
  if (survey.kind === "plan") {
    const { status, metrics, warning } = planResult(survey);
    return [status, ...metrics.map(([label, value]) => `${label} ${value}`), warning].filter(Boolean).join(" · ");
  }
  const distinct = survey.version === 2 ? survey.coverage.distinct : survey.points.length;
  const required = survey.rule?.minimumCount ?? 10;
  const result = distinct < required ? t("cushion_short_coverage") : t("cushion_unverified_layout");
  const warnings = survey.version === 2 ? [
    survey.coverage.duplicates.length ? `${t("cushion_duplicate_points")} ${survey.coverage.duplicates.length}` : "",
    survey.coverage.isolated.length ? `${t("cushion_isolated_points")} ${survey.coverage.isolated.length}` : ""
  ] : [];
  return [`${t("cushion_area_result")} — ${verdict(survey.status)}`, `${distinct} / ${required}`, result, ...warnings].filter(Boolean).join(" · ");
}

function tag(status: SurveyStatus) {
  const badge = document.createElement("span");
  badge.className = `tag ${status === "pending" ? "" : status}`;
  badge.textContent = verdict(status);
  return badge;
}

function renderMetrics(values: Array<[string, string]>) {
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
  return list;
}

function renderPointResult(element: HTMLElement, survey: CushionSurvey, id: string) {
  const values = metrics(survey, id);
  element.hidden = values.length === 0;
  element.replaceChildren();
  if (!values.length) return;
  element.append(renderMetrics(values));
  if (survey.kind === "height") {
    const point = survey.points.find(candidate => candidate.id === id);
    if (survey.rule) {
      const limit = document.createElement("small");
      limit.textContent = `±${survey.rule.max} ${t("form_mm")}`;
      element.append(limit);
    }
    if (point) element.append(tag(point.status));
    if (survey.version === 2 && survey.coverage.duplicates.includes(id)) {
      const note = document.createElement("small");
      note.textContent = t("cushion_duplicate_point");
      element.append(note);
    }
  }
}

function preview() {
  const mode = scope();
  if (mode !== "cushion-plan" && mode !== "cushion-height") return;
  presentCushionResult(evaluate().survey);
}

export function presentCushionResult(survey: CushionSurvey) {
  const rows = survey.kind === "plan" ? planRows() : heightRows();
  for (const element of rows.querySelectorAll<HTMLElement>("[data-point-result]")) {
    renderPointResult(element, survey, element.closest<HTMLElement>("[data-point]")?.dataset.point ?? "");
  }
  const result = document.getElementById("geoCushionPreview")!;
  result.className = `result cushion-conclusion ${survey.status === "ok" ? "ok" : survey.status === "bad" ? "not-ok" : ""}`;
  if (survey.kind === "height") {
    result.textContent = cushionSectionResult(survey);
    return;
  }
  const { status, metrics, warning } = planResult(survey);
  const badge = document.createElement("span");
  badge.className = "tag";
  badge.textContent = status;
  result.replaceChildren(badge, renderMetrics(metrics));
  if (warning) result.append(warning);
}

export function refreshCushionMode() {
  const plan = scope() === "cushion-plan", height = scope() === "cushion-height";
  document.getElementById("geoCushionPlanHelpToggle")!.hidden = !plan;
  root().querySelectorAll<HTMLElement>("[data-geo-save-label]").forEach(label => {
    const key = plan ? "cushion_plan_save" : "form_inspect_and_save";
    if (label.dataset.i18n !== key) {
      label.dataset.i18n = key;
      label.textContent = t(key);
    }
  });
  panel().hidden = !plan && !height;
  document.getElementById("geoCushionPlan")!.hidden = !plan;
  document.getElementById("geoCushionHeight")!.hidden = !height;
  preview();
}

export function restoreCushionSurvey(record?: GeodesyNodeRecord) {
  if (!panel()) return;
  restored = record?.cushionSurvey ? record : undefined;
  const survey = restored?.cushionSurvey;
  selectors().forEach((select, index) => { select.value = survey?.kind === "plan" ? survey.range[index] : ""; });
  renderPlanRows(survey?.kind === "plan" ? survey.points : []);
  heightRows().replaceChildren();
  heightIndex = 0;
  if (survey?.kind === "height") survey.points.forEach(addHeightRow);
  else { addHeightRow(); addHeightRow(); }
  const archive = document.getElementById("geoCushionArchive") as HTMLDetailsElement;
  archive.hidden = !isArchivedCushionSurvey(survey);
  archive.open = false;
  archive.querySelector("p")!.textContent = archive.hidden ? "" : record?.summaryText ?? "";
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
  panel().addEventListener("input", preview);
  root().addEventListener("inspection-repeat", () => {
    restored = undefined;
    document.getElementById("geoCushionArchive")!.hidden = true;
    preview();
  });
  document.getElementById("btnAddCushionHeight")!.addEventListener("click", () => {
    addHeightRow();
    heightRows().querySelector<HTMLElement>("[data-point]:last-child input")?.focus();
    preview();
  });
  document.addEventListener("app:language-changed", preview);
}

export function readCushionSurvey(): GeodesyNodeRecord | null {
  const { survey, criteria, full } = evaluate();
  if (!full) return null;
  const anchor = survey.kind === "height" ? survey.points[0] : undefined;
  const pointLabel = survey.kind === "plan" ? survey.points.map(point => point.id).join(" · ") :
    [t("cushion_top"), anchor && `X ${anchor.x} / Y ${anchor.y}`].filter(Boolean).join(" · ");
  const lines = survey.points.map(point => [point.id, ...metrics(survey, point.id).map(([label, value]) => `${label} ${value}`),
    survey.kind === "height" ? verdict(point.status) : ""].filter(Boolean).join(" · "));
  const reference = survey.kind === "height" ? survey.rule?.reference : CUSHION_PLAN_METHOD;
  if (reference) lines.push(reference);
  return { surveyMode: survey.kind === "plan" ? "cushion-plan" : "cushion-height", cushionSurvey: survey,
    measurementScope: survey.kind === "plan" ? "coordinates" : "height", pointLabel, acceptanceCriteria: criteria,
    status: survey.status, dataStatus: "checked", summaryText: [cushionSectionResult(survey), ...lines].join(" | ") };
}
