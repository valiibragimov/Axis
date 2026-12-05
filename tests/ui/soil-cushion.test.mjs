import test from "node:test";
import assert from "node:assert/strict";
import { openSection, startApp } from "./helpers/production-app.mjs";

const range = ["А", "В", "1", "4"];
const ids = ["1/А", "1/В", "4/А", "4/В"];
const design = ids.map((id, i) => ({ id, project: { x: 100 + 10 * i, y: 200 + 20 * i },
  criteria: [{ metric: "X", min: -3, max: 3 }, { metric: "Y", min: -4, max: 4 }] }));

test("soil cushion plan checks import project criteria, bind readings to the range, and survive reopening", { timeout: 90000 }, async () => {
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
    const rows = page.locator("#geoCushionPlanRows fieldset");
    assert.equal(await rows.count(), 0);
    for (const [i, value] of range.entries()) await axes.nth(i).selectOption(value);
    assert.deepEqual(await rows.locator("legend").allTextContents(), ids);
    const populate = async () => {
      for (const [i, { project }] of design.entries()) {
        for (const [name, value] of Object.entries({ projectX: project.x, projectY: project.y, actualX: project.x + 0.003, actualY: project.y - 0.004 })) {
          await rows.nth(i).locator(`[name="${name}"]`).fill(String(value));
        }
      }
    };
    await populate();
    assert.match(await rows.first().innerText(), /ΔX \+3\.00 мм.*ΔY -4\.00 мм.*ΔS 5\.00 мм/u);
    assert.match(await page.locator("#geoCushionPreview").innerText(), /Недостаточно данных/u);
    await axes.nth(1).selectOption("Г");
    assert.equal(await rows.first().locator('[name="actualX"]').inputValue(), "");
    await axes.nth(1).selectOption("В");
    assert.equal(await rows.last().locator('[name="projectY"]').inputValue(), "");
    await populate();

    await page.getByText("Проектные критерии РД", { exact: true }).click();
    page.once("dialog", dialog => { void dialog.accept(); });
    const data = [{ version: 1, range, system: "Site grid", reference: "РД A-10, rev B, §4", verification: "Approved scheme, ППГР", minimumCount: 4, validFrom: "2025-01-27", validTo: null, points: design }];
    await page.locator("#geoCushionUpload").setInputFiles({ name: "criteria.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)) });
    await page.getByText("Проектные критерии загружены.", { exact: true }).waitFor();
    assert.match(await page.locator("#geoCushionPreview").innerText(), /Соответствует/u);
    await page.locator("#btnGeo").click();
    await page.locator('#geo[data-inspection-mode="saved"]').waitFor();
    const [saved] = await app.records("geoNodes");
    assert.equal(saved.construction, "soil_cushion");
    assert.equal(saved.status, "ok");
    assert.equal(saved.acceptanceCriteria.effectiveOn.length, 10);
    assert.deepEqual(saved.cushionSurvey.points.map(point => point.id), ids);
    assert.equal(saved.cushionSurvey.basis.reference, data[0].reference);
    assert.equal(saved.bimElementId ?? null, null);
    assert.equal((await app.records("inspections")).find(row => row.sourceId === saved.id).checkStatus, "ok");

    await page.reload();
    await openSection(page, "geo");
    await page.locator("#geo [data-step='1'] .node-open-button").first().click();
    assert.equal(await rows.first().locator('[name="projectX"]').inputValue(), "100");
    assert.match(await page.locator("#geoCushionPlanBasis").innerText(), /РД A-10/u);
    await page.evaluate(async () => (await import("/dist/shared/i18n/index.js")).setWorkspaceLanguage("en"));
    assert.equal(await page.locator('#constructionCategory option[value="soil_cushion"]').innerText(), "Soil cushion");
    assert.match(await page.locator("#geoCushionPreview").innerText(), /Area assessment/u);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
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
    const rows = page.locator("#geoCushionHeightRows fieldset");
    assert.deepEqual(await rows.locator("legend").allTextContents(), ["H1", "H2"]);
    const fill = async (index, actual) => {
      const row = rows.nth(index);
      await row.locator('[name="projectH"]').fill("100");
      await row.locator('[name="actualH"]').fill(actual);
      await row.locator('[name="location"]').fill(`Point ${index + 1} on as-built scheme`);
    };
    await fill(0, "100,05");
    await fill(1, "99.949");
    assert.match(await rows.first().innerText(), /ΔH \+50\.00 мм.*Соответствует/u);
    assert.match(await rows.last().innerText(), /ΔH -51\.00 мм.*Не соответствует/u);
    await page.locator("#btnGeo").click();
    await page.locator('#geo[data-inspection-mode="saved"]').waitFor();
    const [original] = await app.records("geoNodes");
    assert.equal(original.status, "bad");
    assert.equal(original.cushionSurvey.rule.minimumCount, 10);

    await openSection(page, "journal");
    await page.locator(`#journalTable tr[data-source-id="${original.id}"] .journal-issue-btn`).click();
    await page.locator(".journal-issue-card__repeat-action").click();
    await page.locator('#geo[data-inspection-mode="repeat"]').waitFor();
    assert.equal(await rows.first().locator('[name="projectH"]').inputValue(), "100");
    assert.equal(await rows.first().locator('[name="actualH"]').inputValue(), "");
    await fill(0, "100");
    await fill(1, "100");
    assert.match(await page.locator("#geoCushionPreview").innerText(), /Недостаточно данных/u);
    for (let i = 2; i < 10; i++) {
      await page.locator("#btnAddCushionHeight").click();
      await fill(i, "100");
    }
    await page.locator('[name="surveyArea"]').fill("Area 1");
    await page.locator('[name="surveyEvidence"]').fill("Approved scheme and survey record");
    await page.locator('[name="accuracyMm"]').fill("10");
    await page.locator('[name="coverage"]').check();
    assert.match(await page.locator("#geoCushionPreview").innerText(), /Соответствует.*10 \/ 10/u);
    await page.locator("#btnGeo").click();
    await page.locator('#geo[data-inspection-mode="saved"]').waitFor();
    const repeated = (await app.records("geoNodes")).find(record => record.repeatOf === original.id);
    assert.equal(repeated.status, "ok");
    assert.equal(repeated.cushionSurvey.points.length, 10);
    assert.equal((await app.read("geoNodes", original.id)).status, "bad");
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
