import test from "node:test";
import assert from "node:assert/strict";
import { openSection, startApp } from "./helpers/production-app.mjs";

const range = ["А", "В", "1", "4"];
const ids = ["1/А", "1/В", "4/А", "4/В"];
const design = ids.map((id, i) => ({ id, project: { x: 100 + 10 * i, y: 200 + 20 * i } }));

test("soil cushion plan preserves readings and omits acceptance when no numerical standard applies", { timeout: 90000 }, async () => {
  const app = await startApp();
  const { page } = app;
  try {
    await openSection(page, "geo");
    await page.locator("#constructionCategory").selectOption("soil_cushion");
    assert.equal(await page.locator("#constructionFieldShell").isVisible(), false);
    assert.deepEqual(await page.locator("#geoSurveyMode option:not([hidden])").evaluateAll(options => options.map(option => option.value)),
      ["cushion-plan", "cushion-height"]);
    assert.equal(await page.locator("[data-normative-date]").count(), 0);
    const axes = page.locator("[data-cushion-axis]");
    for (const [i, value] of ["В", "А", "1", "4"].entries()) await axes.nth(i).selectOption(value);
    const rows = page.locator("#geoCushionPlanRows [data-point]");
    assert.equal(await rows.count(), 0);
    assert.match(await page.locator("#geoCushionPreview").innerText(), /Не завершено\s+Точки\s+0\/4/u);
    assert.equal(await page.locator("#btnGeo").innerText(), "Сохранить измерения");
    assert.equal(await page.locator("#geo .module-help-toggle:visible").count(), 1);
    for (const [i, value] of range.entries()) await axes.nth(i).selectOption(value);
    assert.deepEqual(await rows.locator("h4").allTextContents(), ids);
    const populate = async () => {
      for (const [i, { project }] of design.entries()) {
        for (const [name, value] of Object.entries({ projectX: project.x, projectY: project.y, actualX: project.x + 0.003, actualY: project.y - 0.004 })) {
          await rows.nth(i).locator(`[name="${name}"]`).fill(String(value));
        }
      }
    };
    await populate();
    assert.deepEqual(await rows.first().locator("dt").allTextContents(), ["ΔX", "ΔY", "ΔS"]);
    assert.deepEqual(await rows.first().locator("dd").allTextContents(), ["+3.00 мм", "-4.00 мм", "5.00 мм"]);
    const planResult = page.locator("#geoCushionPreview");
    assert.equal(await planResult.locator(".tag").innerText(), "Измерено");
    assert.deepEqual(await planResult.locator("dd").allTextContents(), ["4/4", "3.00 мм", "4.00 мм", "5.00 мм"]);
    await axes.nth(1).selectOption("Г");
    assert.equal(await rows.first().locator('[name="actualX"]').inputValue(), "");
    await axes.nth(1).selectOption("В");
    assert.equal(await rows.last().locator('[name="projectY"]').inputValue(), "");
    await populate();

    assert.equal(await page.getByText("Проектные критерии РД", { exact: true }).count(), 0);
    const comment = page.locator("#geo .inspection-actions [data-inspection-comment]");
    await comment.locator("summary").click();
    await comment.locator("textarea").fill("Outline survey completed");
    await page.locator("#btnGeo").click();
    await page.locator('#geo[data-inspection-mode="saved"]').waitFor();
    const [saved] = await app.records("geoNodes");
    assert.equal(saved.construction, "soil_cushion");
    assert.equal(saved.status, "measured");
    assert.equal(saved.inspectionComment, "Outline survey completed");
    assert.equal(saved.acceptanceCriteria.effectiveOn.length, 10);
    assert.deepEqual(saved.cushionSurvey.points.map(point => point.id), ids);
    assert.equal(saved.cushionSurvey.basis, null);
    assert.equal(saved.bimElementId ?? null, null);
    assert.equal((await app.records("inspections")).find(row => row.sourceId === saved.id).checkStatus, "measured");

    await openSection(page, "journal");
    await page.locator(`#journalTable tr[data-source-id="${saved.id}"] .journal-status-badge.measured`).waitFor();
    await page.reload();
    await openSection(page, "geo");
    await page.locator("#geo [data-step='1'] .node-open-button").first().click();
    assert.equal(await rows.first().locator('[name="projectX"]').inputValue(), "100");
    assert.equal(await comment.locator("textarea").inputValue(), "Outline survey completed");
    await page.locator('[data-help-target="geoCushionPlanHelp"]').click();
    assert.match(await page.locator("#workspaceHelp").innerText(), /ГОСТ Р 58945-2020/u);
    await page.keyboard.press("Escape");
    await page.evaluate(async () => (await import("/dist/shared/i18n/index.js")).setWorkspaceLanguage("en"));
    assert.equal(await page.locator('#constructionCategory option[value="soil_cushion"]').innerText(), "Soil cushion");
    assert.equal(await planResult.locator(".tag").innerText(), "Measured");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator("#geoCushionPlanRows").evaluate(list => list.scrollHeight > list.clientHeight), true);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test("soil cushion elevations preserve individual verdicts and repeat measurement evidence", { timeout: 90000 }, async () => {
  const app = await startApp();
  const { page } = app;
  try {
    await openSection(page, "geo");
    await page.locator("#constructionCategory").selectOption("soil_cushion");
    await page.locator("#geoSurveyMode").selectOption("cushion-height");
    const rows = page.locator("#geoCushionHeightRows [data-point]");
    assert.deepEqual(await rows.locator("h4").allTextContents(), ["H1", "H2"]);
    const fill = async (index, actual) => {
      const row = rows.nth(index);
      await row.locator('[name="projectH"]').fill("100");
      await row.locator('[name="actualH"]').fill(actual);
      await row.locator('[name="x"]').fill(String(index * 2));
      await row.locator('[name="y"]').fill("1");
    };
    await fill(0, "100,05");
    await fill(1, "99.949");
    assert.equal(await rows.first().locator("dd").innerText(), "+50.00 мм");
    assert.equal(await rows.first().locator(".tag.ok").innerText(), "Соответствует");
    assert.equal(await rows.last().locator("dd").innerText(), "-51.00 мм");
    assert.equal(await rows.last().locator(".tag.bad").innerText(), "Не соответствует");
    assert.equal(await rows.first().locator("input").count(), 4);
    const comment = page.locator("#geo .inspection-actions [data-inspection-comment]");
    await comment.locator("summary").click();
    await comment.locator("textarea").fill("Recheck before foundation placement");
    await page.locator("#btnGeo").click();
    await page.locator('#geo[data-inspection-mode="saved"]').waitFor();
    const [original] = await app.records("geoNodes");
    assert.equal(original.status, "bad");
    assert.equal(original.cushionSurvey.rule.minimumCount, 10);
    assert.equal(original.inspectionComment, "Recheck before foundation placement");
    assert.equal(original.cushionSurvey.version, 2);
    assert.equal(original.cushionSurvey.points[1].x, 2);

    await openSection(page, "journal");
    const journalRow = page.locator(`#journalTable tr[data-source-id="${original.id}"]`);
    assert.match(await journalRow.innerText(), /Recheck before foundation placement/u);
    await journalRow.locator(".journal-issue-btn").click();
    await page.locator(".journal-issue-card__repeat-action").click();
    await page.locator('#geo[data-inspection-mode="repeat"]').waitFor();
    assert.equal(await rows.first().locator('[name="projectH"]').inputValue(), "100");
    assert.equal(await rows.first().locator('[name="actualH"]').inputValue(), "");
    assert.equal(await comment.locator("textarea").inputValue(), "");
    await fill(0, "100");
    await fill(1, "100");
    assert.match(await page.locator("#geoCushionPreview").innerText(), /Недостаточно данных/u);
    for (let i = 2; i < 10; i++) {
      await page.locator("#btnAddCushionHeight").click();
      await fill(i, "100");
    }
    assert.match(await page.locator("#geoCushionPreview").innerText(), /10 \/ 10.*Расположение и точность съёмки не подтверждены/u);
    await page.locator("#btnGeo").click();
    await page.locator('#geo[data-inspection-mode="saved"]').waitFor();
    const repeated = (await app.records("geoNodes")).find(record => record.repeatOf === original.id);
    assert.equal(repeated.status, "pending");
    assert.equal(repeated.cushionSurvey.points.length, 10);
    assert.equal((await app.read("geoNodes", original.id)).status, "bad");
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
