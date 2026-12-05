import { t } from "../../../shared/i18n/index.js";
import { defaultNumbers, defaultRusLetters } from "../../../utils.js";
import { getInspectionMode } from "../inspection-form.js";
import { measurementNumber } from "../acceptance.js";
import { localInspectionDate } from "../normative-rules.js";
import type { GeodesyNodeRecord } from "../geodesy/types.js";
import {
  cushionIntersections, evaluateCushionHeight, evaluateCushionPlan, projectCushionPlan,
  type AxisRange, type CushionSurvey, type HeightReading, type PlanReading, type ProjectPlan, type SurveyStatus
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
let projectPlans: unknown;
let planProject: string | null = null;
let request = 0;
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
  const group = document.createElement("fieldset");
  group.dataset.point = pointId;
  const legend = document.createElement("legend");
  legend.textContent = pointId;
  const fields = document.createElement("div");
  fields.className = "grid-2";
  const result = document.createElement("p");
  result.className = "caption";
  result.dataset.pointResult = "";
  group.append(legend, fields, result);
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
  document.getElementById("geoCushionRangeHint")!.hidden = intersections().length > 0;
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

function sameRange(a: AxisRange, b: AxisRange) {
  return a.every((value, index) => value === b[index]);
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
    const full = ids.length === 4 && points.length === ids.length &&
      new Set(points.map(point => JSON.stringify(point.project))).size === ids.length &&
      new Set(points.map(point => JSON.stringify(point.actual))).size === ids.length;
    const saved = snapshot?.cushionSurvey;
    const current = projectCushionPlan(projectPlans, range, ids);
    const effective = current && date >= current.validFrom && (current.validTo === null || date <= current.validTo);
    const basis = saved?.kind === "plan" && sameRange(range, saved.range) ? saved.basis : effective ? current : null;
    const survey = evaluateCushionPlan(range, ids, points, basis, full);
    return { full, survey, criteria: { reference: basis?.reference ?? "", confirmed: !!basis, limits: {}, effectiveOn: date } };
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

function pointText(survey: CushionSurvey, id: string) {
  if (survey.kind === "plan") {
    const point = survey.points.find(candidate => candidate.id === id);
    if (!point) return "";
    const checks = point.checks.map(check => `${check.metric === "axis" ? t("cushion_axis_distance") : check.metric === "axis-offset" ? t("cushion_axis_normal") : `Δ${check.metric}`} ${signed(check.delta)} [${check.min}; ${check.max}] · ${verdict(check.status)}`);
    return [`ΔX ${signed(point.dx)} · ΔY ${signed(point.dy)} · ΔS ${point.distance.toFixed(2)} ${t("form_mm")}`,
      ...checks, checks.length ? survey.basis?.reference : t("cushion_no_plan_limit"), verdict(point.status)].filter(Boolean).join(" · ");
  }
  const point = survey.points.find(candidate => candidate.id === id);
  if (!point) return "";
  return [point.location, `ΔH ${signed(point.delta)}`, survey.rule ? `±${survey.rule.max} ${t("form_mm")} · ${survey.rule.reference}` : "",
    verdict(point.status)].filter(Boolean).join(" · ");
}

function sectionResult(survey: CushionSurvey) {
  const coverage = survey.kind === "height" ? ` · ${survey.points.length} / ${survey.rule?.minimumCount ?? 10} ${t("cushion_measurements")}` : "";
  return `${t("cushion_area_result")} — ${verdict(survey.status)}${coverage}`;
}

function preview() {
  if (!["cushion-plan", "cushion-height"].includes(scope() ?? "")) return;
  const { survey } = evaluate();
  for (const element of panel().querySelectorAll<HTMLElement>("[data-point-result]")) {
    const id = element.closest<HTMLElement>("[data-point]")?.dataset.point ?? "";
    element.textContent = pointText(survey, id);
  }
  const design = document.getElementById("geoCushionPlanBasis")!;
  design.textContent = survey.kind === "plan" && survey.basis ? `${survey.basis.system} · ${survey.basis.reference}` : "";
  document.getElementById("geoCushionPreview")!.textContent = sectionResult(survey);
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

export function resetCushionProject() {
  ++request;
  planProject = null;
  projectPlans = undefined;
}

export function mountCushionSurvey(getProject: () => string | null, load: (projectId: string) => Promise<unknown>,
  savePlans: (projectId: string, plans: ProjectPlan[]) => Promise<void>) {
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
    const coverage = input(panel(), "coverage");
    if (scope() === "cushion-height" && event.target !== coverage) coverage.checked = false;
    preview();
  });
  root().addEventListener("inspection-repeat", () => { restored = undefined; preview(); });
  document.getElementById("btnAddCushionHeight")!.addEventListener("click", () => {
    addHeightRow();
    input(panel(), "coverage").checked = false;
    heightRows().querySelector<HTMLElement>("fieldset:last-child input")?.focus();
    preview();
  });
  const loadPlan = async () => {
    const id = getProject();
    if (scope() !== "cushion-plan" || !id || id === planProject) return;
    const generation = ++request;
    try {
      const plans = await load(id);
      if (getProject() !== id || generation !== request) return;
      planProject = id;
      projectPlans = plans;
      preview();
    } catch {
      if (getProject() === id && generation === request) {
        document.getElementById("geoCushionPlanBasis")!.textContent = t("cushion_project_load_error");
      }
    }
  };
  root().addEventListener("geo-survey-mode", () => { void loadPlan(); });
  document.addEventListener("app:project-context-updated", () => { void loadPlan(); });
  selectors()[0].addEventListener("focus", () => { void loadPlan(); });
  const upload = document.getElementById("geoCushionUpload") as HTMLInputElement;
  const uploadResult = document.getElementById("geoCushionUploadResult")!;
  upload.addEventListener("change", async () => {
    const file = upload.files?.[0];
    const project = getProject();
    if (!file || !project) return;
    upload.disabled = true;
    try {
      if (file.size > 200_000) throw new Error("size");
      const data: unknown = JSON.parse(await file.text());
      if (!Array.isArray(data) || !data.length) throw new Error("format");
      const plans = data.map(item => {
        if (!Array.isArray(item?.range) || item.range.length !== 4) return null;
        return projectCushionPlan(data, item.range, cushionIntersections(item.range, defaultRusLetters, defaultNumbers));
      });
      if (plans.some(plan => plan == null)) throw new Error("criteria");
      if (getProject() !== project || !window.confirm(t("cushion_import_confirm"))) return;
      await savePlans(project, plans.filter(plan => plan != null));
      if (getProject() !== project) return;
      ++request;
      projectPlans = plans;
      planProject = project;
      uploadResult.textContent = t("cushion_import_success");
      preview();
    } catch {
      if (getProject() === project) uploadResult.textContent = t("cushion_import_error");
    } finally {
      upload.value = "";
      upload.disabled = false;
    }
  });
  document.addEventListener("app:language-changed", preview);
}

export function readCushionSurvey(): GeodesyNodeRecord | null {
  const { survey, criteria, full } = evaluate();
  if (!full) return null;
  const pointLabel = survey.kind === "plan" ? survey.points.map(point => point.id).join(" · ") : (survey.evidence.area || t("cushion_top"));
  const lines = survey.points.map(point => `${point.id} · ${pointText(survey, point.id)}`);
  if (survey.kind === "height" && survey.evidence.reference) {
    lines.push(`${survey.evidence.reference} · ${t("cushion_accuracy")} ${survey.evidence.accuracyMm ?? "—"}`);
  }
  return { surveyMode: survey.kind === "plan" ? "cushion-plan" : "cushion-height", cushionSurvey: survey,
    measurementScope: survey.kind === "plan" ? "coordinates" : "height", pointLabel, acceptanceCriteria: criteria,
    status: survey.status, dataStatus: "checked", summaryText: [sectionResult(survey), ...lines].join(" | ") };
}
