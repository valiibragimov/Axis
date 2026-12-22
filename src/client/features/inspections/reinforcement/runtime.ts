import { measurementHtml } from "../measurement-view.js";
import type { LinkedJournalWrite } from "../../../types/module-records.js";
import { inspectionLimitLabel } from "../limit-label.js";
import { inspectionMetadata, setInspectionHistoryMetadata } from "../inspection-form.js";
import { markInspectionMode, canReplaceInspection, startNewInspection, serializeInspectionSave } from "../inspection-form.js";
import type { AcceptanceCriteria } from "../acceptance.js";
import { t } from "../../../shared/i18n/index.js";
import { TOLERANCES } from "../../../config.js";
import {
  getConstructionEntityLabels,
  getConstructionLabel
} from "../../../app/construction.js";
import { getInspectionToleranceValue } from "../../../app/inspection-registry.js";
import {
  buildNodeDeleteIconButton,
  setupNodeCardInteractions
} from "../../../app/ui/node-card-interactions.js";
import {
  renderRegulatoryBasisHtml
} from "../../../app/services/regulatory-basis.js";
import {
  checkStrictMatch,
  checkTolerance,
  escapeHtml,
  formatCheckResult,
  parseDecimal,
  sanitizeHtml,
  validateRequiredField
} from "../../../utils.js";
import {
  buildReinforcementJournalPayload,
  reinforcementReadings,
  reinforcementScope,
  evaluateReinforcementCheck
} from "./evaluation.js";
import {
  createReinforcementForm,
  isSameReinforcementCheckIdentity,
  type ReinforcementBimFormApi,
  type ReinforcementForm
} from "./form.js";
import {
  createReinforcementRowsRuntime,
  type ReinforcementRowsRuntime
} from "./rows-runtime.js";
import type { ReinforcementDomBindings } from "./dom.js";
import type { ReinforcementService } from "./service.js";
import type {
  ReinforcementCheckRecord,
  ReinforcementMeasurements,
  ReinforcementState
} from "./types.js";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ReinforcementBimRuntimeApi
  extends ReinforcementBimFormApi {
  initBindings(): void;
  loadElements(projectId?: string | null): Promise<void>;
  renderVisualPanel(): void;
  getMark(): string | null;
  setFieldAutofilled(
    field: HTMLInputElement | null,
    isAutofilled: boolean
  ): void;
}

export interface ReinforcementRuntimeDependencies {
  state: ReinforcementState;
  service: ReinforcementService;
  dom: ReinforcementDomBindings;
  bim: ReinforcementBimRuntimeApi;
  inspectionState: Record<string, boolean>;
  inspectionChecked: Record<string, boolean>;
  storage: StorageLike;
  storageKey: string;
  getCurrentProjectId(): string | null;
  validateProject(projectId: string | null): boolean;
  setConstruction(
    construction: string,
    subtype?: string,
    pileElement?: string
  ): unknown;
  notify(message: string, tone?: string): void;
  confirm(message: string): boolean | Promise<boolean>;
  updateSummary(): unknown;
  addJournalEntry(payload: Record<string, unknown>): unknown;
  upsertJournalEntry(payload: Record<string, unknown>): unknown;
  notifyFirestoreSyncStatus(docRef: unknown): unknown;
}

function formatDate(timestamp: number) {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function safe(value: unknown) {
  return escapeHtml(value == null ? "" : String(value));
}

function getRowsForCheck(check: ReinforcementCheckRecord) {
  return check.columns || check.beams || check.walls || null;
}

interface ReinforcementMeasurementResult {
  name: string;
  ok: boolean;
  html: string;
  regulatoryDoc: string;
}

export function buildReinforcementMeasurementResults(measurements: ReinforcementMeasurements, includeHoops: boolean, _construction: string, _subtype: string, criteria?: AcceptanceCriteria | null, includeStep = true) {
  return reinforcementReadings(measurements, criteria, { includeHoops, includeStep }).flatMap(({ name, key, p, a, basis, verdict }) => {
    if (p == null && a == null) return [];
    const text = t(verdict === "ok" ? "engineering_conforms" : verdict === "exceeded" ? "engineering_nonconforms" : verdict === "incomplete" ? "engineering_incomplete" : "assessment_no_applicable_limit");
    return [{ name, ok: verdict === "ok", regulatoryDoc: key === "diameter" ? "PROJECT_DESIGN" : basis?.reference || "",
      html: measurementHtml({
        name, project: p, actual: a, delta: p == null || a == null ? "—" : (a - p).toFixed(1),
        limit: key === "diameter" ? t("inspection_nominal_diameter") : inspectionLimitLabel(basis, key),
        verdict: text, status: verdict
      }) }];
  });
}

export function createReinforcementRuntime(
  dependencies: ReinforcementRuntimeDependencies
) {
  const {
    state,
    service,
    dom,
    bim,
    inspectionState,
    inspectionChecked,
    storage,
    storageKey,
    getCurrentProjectId,
    validateProject,
    setConstruction,
    notify,
    confirm,
    updateSummary,
    upsertJournalEntry,
    notifyFirestoreSyncStatus
  } = dependencies;
  let initialized = false;
  let form: ReinforcementForm;
  let rows: ReinforcementRowsRuntime;

  rows = createReinforcementRowsRuntime({
    state,
    dom,
    storage,
    getCurrentProjectId,
    getConstructionKey: () => form?.getSelectedConstructionKey() || "",
    getConstructionSubtype: () =>
      form?.getSelectedConstructionSubtype() || "",
    getConstructionFlags: () => form.getConstructionFlags(),
    getBimMark: bim.getMark,
    setBimFieldAutofilled: bim.setFieldAutofilled,
    notify
  });
  form = createReinforcementForm({
    state,
    dom,
    bim,
    rows,
    inspectionState,
    inspectionChecked,
    notify,
    setConstruction
  });

  function projectStorageKey() {
    return `${storageKey}_${getCurrentProjectId() || "no_project"}`;
  }

  function saveLocalChecks() {
    storage.setItem(
      projectStorageKey(),
      JSON.stringify(Array.from(state.checks.entries()))
    );
  }

  async function loadChecks() {
    state.checks.clear();
    const projectId = getCurrentProjectId();
    await bim.loadElements(projectId);
    if (!projectId) return;
    try {
      const loaded = await service.loadChecks(projectId);
      loaded.forEach((check, id) => state.checks.set(id, check));
      saveLocalChecks();
    } catch (error) {
      console.error(
        "[loadReinfChecks] Ошибка загрузки из Firestore:",
        error
      );
      const raw = storage.getItem(projectStorageKey());
      if (!raw) return;
      try {
        const entries = JSON.parse(raw);
        entries.forEach(
          ([id, check]: [string, ReinforcementCheckRecord]) =>
            state.checks.set(id, check)
        );
      } catch (parseError) {
        console.warn(
          "[loadReinfChecks] Ошибка парсинга localStorage:",
          parseError
        );
      }
    }
  }

  function historyReadings(check: ReinforcementCheckRecord) {
    const scope = reinforcementScope(check);
    const rows = getRowsForCheck(check);
    const values = (rows || [check]).flatMap((item, index) =>
      reinforcementReadings(item, check.acceptanceCriteria, scope)
        .filter(({ a, p }) => a != null && p != null)
        .map(reading => ({ ...reading, mark: rows ? item.marking || "#" + (index + 1) : "" })));
    const first = values.find(item => item.verdict === "exceeded") ??
      values.find(item => item.key !== "diameter") ?? values[0];
    if (!first) return "";
    const line = ({ mark, name, p, a, basis, key, verdict }: typeof first) => {
      const limit = key === "diameter" ? t("inspection_nominal_diameter") : inspectionLimitLabel(basis, key);
      const delta = Number((Number(a) - Number(p)).toFixed(6));
      return measurementHtml({ name: [mark, name].filter(Boolean).join(" · "), project: p, actual: a, delta, limit, status: verdict });
    };
    const rest = values.filter(value => value !== first).map(line).join("");
    return line(first) + (rest ? `<details class="history-readings"><summary>${t("history_measurements")}</summary>${rest}</details>` : "");
  }

  function checkLocationInfo(check: ReinforcementCheckRecord) {
    if (check.columns) {
      const markings = check.columns
        .map((item) => safe(item.marking))
        .filter(Boolean)
        .join(", ");
      return `<div class="node-data-row"><span class="node-label" data-i18n="saved_columns">Колонн:</span><span class="node-values"><strong>${check.columns.length} шт.</strong>${markings ? ` (${markings})` : ""}</span></div>`;
    }
    if (check.beams) {
      const markings = check.beams
        .map((item) => safe(item.marking))
        .filter(Boolean)
        .join(", ");
      return `<div class="node-data-row"><span class="node-label" data-i18n="saved_beams">Балок:</span><span class="node-values"><strong>${check.beams.length} шт.</strong>${markings ? ` (${markings})` : ""}</span></div>`;
    }
    if (check.walls) {
      const labels = getConstructionEntityLabels(
        String(check.construction || check.constructionType || ""),
        "reinforcement",
        String(check.constructionSubtype || "")
      );
      const title =
        labels.pluralGenitive.charAt(0).toLocaleUpperCase("ru") +
        labels.pluralGenitive.slice(1);
      return `<div class="node-data-row"><span class="node-label">${safe(title)}:</span><span class="node-values"><strong>${check.walls.length} шт.</strong></span></div>`;
    }
    if (check.location) {
      const stair = check.stairName ? `${safe(check.stairName)}, ` : "";
      const floor = check.floor ? `Этаж ${safe(check.floor)}, ` : "";
      return `<div class="node-data-row"><span class="node-label" data-i18n="saved_location">Местоположение:</span><span class="node-values">${stair}${floor}${safe(check.location)}</span></div>`;
    }
    return "";
  }

  function renderChecks() {
    const list = dom.reinfChecksList;
    if (!list) return;
    list.innerHTML = "";
    if (!state.checks.size) {
      list.innerHTML =
        '<div class="caption" style="padding:10px">Пока нет сохранённых проверок. Заполните форму и нажмите «Сохранить проверку».</div>';
      return;
    }
    const items = [...state.checks.entries()].sort(
      (left, right) =>
        Number(right[1].createdAt || 0) -
        Number(left[1].createdAt || 0)
    );
    items.forEach(([id, check]) => {
      const evaluation = evaluateReinforcementCheck(check);
      const status = evaluation.status || "empty";
      const statusLabel = status === "ok"
        ? t("saved_ok")
        : status === "exceeded"
          ? t("saved_exceeded")
          : evaluation.hasUnverifiedMeasurements ? t("assessment_no_applicable_limit") : t("assessment_pending");
      const statusClass = status === "ok"
        ? "status-ok"
        : status === "exceeded"
          ? "status-bad"
          : "status-empty";
      const row = dom.document.createElement("div");
      row.className = "node node-enhanced";
      row.dataset.checkId = id;
      row.innerHTML = `
        <div class="node-main">
          <div class="node-header">
            <div class="node-title">
              <span class="node-icon">🔧</span>
              <span data-i18n="saved_inspection_on">Проверка от</span> ${formatDate(Number(check.createdAt || Date.now()))}
            </div>
            <div class="node-header-controls">
              <span class="status-tag ${statusClass}" data-i18n="saved_${status === "ok" ? "ok" : status === "exceeded" ? "exceeded" : "empty"}">${statusLabel}</span>
              ${buildNodeDeleteIconButton("Удалить проверку")}
            </div>
          </div>
          <div class="node-data">
            ${check.floor ? `<div class="node-data-row"><span class="node-label" data-i18n="saved_floor">Этаж:</span><span class="node-values">${safe(check.floor)}</span></div>` : ""}
            ${checkLocationInfo(check)}
            ${historyReadings(check)}
          </div>
        </div>`;
      row.querySelector(".history-readings")?.addEventListener("click", event => event.stopPropagation());
      setupNodeCardInteractions(row, {
        onOpen: () => loadCheck(id),
        onDelete: async () => {
          if (!(await confirm("Удалить эту проверку?"))) return;
          const projectId = getCurrentProjectId();
          if (projectId) await service.deleteCheck(projectId, id);
          state.checks.delete(id);
          if (state.currentCheckId === id) state.currentCheckId = null;
          saveLocalChecks();
          renderChecks();
          updateSummary();
        }
      });
      setInspectionHistoryMetadata(row, check, status, "reinforcement");
      list.appendChild(row);
    });
  }

  async function loadCheck(id: string) {
    const check = state.checks.get(id);
    if (!check || !canReplaceInspection("reinforcement")) return false;
    if (await form.restoreCheck({ ...check, id }) === false) return false;
    markInspectionMode("reinforcement", "edit", check.inspectionComment);
    form.openRestoredCheckForm();
    return true;
  }

  function renderRunResult(check: ReinforcementCheckRecord) {
    const construction = String(
      check.construction || check.constructionType || ""
    );
    const subtype = String(check.constructionSubtype || "");
    const rowsForCheck = getRowsForCheck(check);
    const { includeHoops, includeStep } = reinforcementScope(check);
    const groups = rowsForCheck || [check];
    const rendered = groups.map((item, index) => {
      const results = buildReinforcementMeasurementResults(
        item,
        includeHoops,
        construction,
        subtype,
        check.acceptanceCriteria,
        includeStep
      );
      if (!results.length) return "";
      const marking = String(item.marking || "").trim();
      const title = rowsForCheck
        ? `<div class="check-group-title">${safe(marking || `Элемент ${index + 1}`)}</div>`
        : "";
      return `${title}${results.map((result) => result.html).join("")}`;
    }).filter(Boolean);
    const evaluation = evaluateReinforcementCheck(check);
    const anyCheck = evaluation.status !== "empty";
    const allOk = evaluation.status === "ok";
    if (dom.reinfResult) {
      dom.reinfResult.className = `result ${anyCheck ? (allOk ? "ok" : "not-ok") : ""}`;
      dom.reinfResult.innerHTML = sanitizeHtml(
        anyCheck
          ? `
            ${rendered.join("")}
            <b style="margin-top: 12px; display: block;">
              ${
                allOk
                  ? t("inspection_parameters_within_limits")
                  : "Есть несоответствия, требуется корректировка."
              }
            </b>
            ${evaluation.hasIncompleteMeasurements ? `<p>${t("engineering_incomplete")}</p>` : ""}
            ${renderRegulatoryBasisHtml({
              moduleKey: "reinforcement",
              checkKind: construction || "default",
              subtype,
              helpTargetId: "reinfHelpContent"
            })}
          `
          : `${rendered.join("")}<b>${t(evaluation.hasUnverifiedMeasurements ? "assessment_no_applicable_limit" : "engineering_incomplete")}</b>${renderRegulatoryBasisHtml({ moduleKey: "reinforcement", checkKind: construction, subtype })}`
      );
    }
    inspectionState.reinforcement = anyCheck && allOk;
    inspectionChecked.reinforcement = anyCheck;
    return { evaluation, anyCheck, allOk };
  }

  async function runCheck() {
    const projectId = getCurrentProjectId();
    if (!validateProject(projectId)) return;
    const flags = form.getConstructionFlags();
    if (flags.isUnsupported) {
      form.setUnsupportedState({ notify: true });
      return;
    }
    if (flags.isColumn && !state.columns.length) {
      if (dom.reinfResult) {
        dom.reinfResult.className = "result";
        dom.reinfResult.textContent =
          "Добавьте хотя бы одну колонну для проверки.";
      }
      inspectionState.reinforcement = false;
      inspectionChecked.reinforcement = false;
      return;
    }
    if (flags.isBeam && !state.beams.length) {
      if (dom.reinfResult) {
        dom.reinfResult.className = "result";
        dom.reinfResult.textContent =
          "Добавьте хотя бы одну балку для проверки.";
      }
      inspectionState.reinforcement = false;
      inspectionChecked.reinforcement = false;
      return;
    }
    if (flags.isWall && !state.walls.length) {
      if (dom.reinfResult) {
        dom.reinfResult.className = "result";
        dom.reinfResult.textContent =
          "Добавьте хотя бы одну стену для проверки.";
      }
      inspectionState.reinforcement = false;
      inspectionChecked.reinforcement = false;
      return;
    }
    const check = form.readCheck(
      state.currentCheckId
        ? state.checks.get(state.currentCheckId) || null
        : null
    );
    renderRunResult(check);
    await saveCheck();
    updateSummary();
  }

  function requiresFloor(flags: ReturnType<typeof form.getConstructionFlags>) {
    if (flags.behavior.floorRequired === false) return null;
    if (flags.isPlate || flags.isStair) return dom.reinfFloorEl;
    if (flags.isColumn) return dom.reinfColumnFloorEl;
    if (flags.isBeam) return dom.reinfBeamFloorEl;
    if (flags.isWall) return dom.reinfWallFloorEl;
    return null;
  }

  async function saveCheck(
    { skipJournalOnce: skipJournalOption = false } = {}
  ) {
    return serializeInspectionSave("reinforcement", () => persistCheck(skipJournalOption));
  }

  async function persistCheck(skipJournalOption: boolean) {
    const projectId = getCurrentProjectId();
    if (!validateProject(projectId) || !projectId) return;
    const flags = form.getConstructionFlags();
    if (flags.isUnsupported) {
      form.setUnsupportedState({ notify: true });
      return;
    }
    const floor = requiresFloor(flags);
    if (floor && !validateRequiredField(floor, "Этаж")) return;
    const currentId = state.currentCheckId;
    const current = currentId
      ? state.checks.get(currentId) || null
      : null;
    const candidate = form.readCheck(current);
    const existing =
      current &&
      isSameReinforcementCheckIdentity(current, candidate)
        ? current
        : null;
    const provisionalId = currentId && (!current || existing) ? currentId : crypto.randomUUID();
    Object.assign(candidate, inspectionMetadata("reinforcement", existing));
    const evaluation = evaluateReinforcementCheck(candidate);
    candidate.status = evaluation.status;
    candidate.summaryText = evaluation.summaryText;
    candidate.lastMsg = dom.reinfResult?.innerHTML || "";
    candidate.projectId = projectId;
    candidate.module = "reinforcement";
    candidate.createdAt = existing?.createdAt || candidate.createdAt ||
      Date.now();
    candidate.id = provisionalId;
    state.currentCheckId = provisionalId;

    let finalId = provisionalId;
    const commitInspection = async (journal?: LinkedJournalWrite) => {
      const result = existing
        ? await service.updateCheck(projectId, provisionalId, candidate, journal)
        : await service.createCheck(projectId, candidate, journal);
      finalId = result.id;
      notifyFirestoreSyncStatus(result.ref);
    };
    try {
      if (skipJournalOption) {
        await commitInspection();
      } else {
        const journalId = await upsertJournalEntry(
          { ...buildReinforcementJournalPayload(candidate, finalId), projectId, sourceRecord: candidate, commitInspection }
        );
        if (!journalId) return;
      }
      if (getCurrentProjectId() !== projectId) return;
      state.checks.set(finalId, { ...candidate, id: finalId });
      saveLocalChecks();
      renderChecks();
      state.currentCheckId = null;
      markInspectionMode("reinforcement", "saved");
    } catch (error) {
      console.error(
        "[btnSaveReinfCheck] Ошибка сохранения в Firestore:",
        error
      );
      notify("Ошибка сохранения в Firestore.", "error");
    }
    updateSummary();
  }

  function clearForm() {
    if (!startNewInspection("reinforcement")) return;
    form.clear();
    if (form.getConstructionFlags().isWall) rows.clearWallsDraft();
  }

  async function clearChecks() {
    if (!(
      await confirm(
        "Удалить все сохранённые проверки армирования для текущего проекта?"
      )
    )) return;
    const projectId = getCurrentProjectId();
    if (!projectId) {
      notify(
        "Сначала создайте объект или выберите существующий.",
        "warning"
      );
      return;
    }
    try {
      await service.clearChecks(projectId);
      state.checks.clear();
      state.currentCheckId = null;
      saveLocalChecks();
      renderChecks();
      inspectionState.reinforcement = false;
      inspectionChecked.reinforcement = false;
      updateSummary();
      notify(
        "Сохранённые проверки армирования удалены.",
        "success"
      );
    } catch (error) {
      console.error(
        "[btnClearReinfChecks] Ошибка удаления из Firestore:",
        error
      );
      notify(
        `Ошибка удаления проверок: ${error instanceof Error ? error.message : String(error)}`,
        "error"
      );
    }
  }

  function bind() {
    rows.bind();
    dom.construction?.addEventListener(
      "change",
      () => form.updateFieldsVisibility(true)
    );
    dom.btnReinf?.addEventListener("click", () => void runCheck());
    dom.btnSaveReinfCheck?.addEventListener(
      "click",
      () => void saveCheck()
    );
    dom.btnClearReinfForm?.addEventListener("click", clearForm);
    dom.btnClearReinfChecks?.addEventListener(
      "click",
      () => void clearChecks()
    );
  }

  function init() {
    if (initialized) return;
    initialized = true;
    form.init();
    bim.initBindings();
    bind();
    void bim.loadElements(getCurrentProjectId());
    if (dom.document.readyState === "loading") {
      dom.document.addEventListener(
        "DOMContentLoaded",
        () => form.updateFieldsVisibility(false),
        { once: true }
      );
    } else {
      form.updateFieldsVisibility(false);
    }
  }

  return {
    init,
    form,
    rows,
    runCheck,
    saveCheck,
    loadCheck,
    clearForm,
    clearChecks,
    loadChecks,
    saveChecks: saveLocalChecks,
    renderChecks,
    loadBimElements: bim.loadElements,
    renderBimVisualPanel: bim.renderVisualPanel
  };
}

export type ReinforcementRuntime =
  ReturnType<typeof createReinforcementRuntime>;
