// 日期 2026-11-23，执行者 Codex。通过界面验证机型限位、机床读数和精细毛坯断点。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('./operate-actions.cjs');

async function main() {
  const browser = await chromium.launch({ channel: 'msedge', args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const report = { date: new Date().toISOString(), errors: [] };
  try {
    const page = await browser.newPage({ viewport: { width: 1450, height: 950 } });
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8914/');
    await page.waitForFunction(() => window.studio?.state.loaded);
    const workspace = {
      format: 'bo-cnc-workspace', version: 4, system: 'five-axis',
      program: { name: 'MCS_TEST.MPF', text: 'SUPA G0 D0 X0 Y0 Z0\nM0\nG0 X0 Y0 Z3\nS1800 M3\nG1 Z-1 F180\nG1 X3\nG0 Z10\nM30' },
      controller: { machineOrigin: [1, 2, 30], setupTool: 1, tools: { 1: { physicalLength: 4, length: 4, radius: 1, cuttingLength: 7 } } },
      settings: { stock: [16, 16, 10], voxelResolutionMm: .5, voxelChunkSize: 16 },
    };
    assert.ok((await page.evaluate(w => studio.applyWorkspace(w), workspace)).loaded);
    await page.waitForFunction(() => studio.scene.voxelBaselineReady);
    await page.locator('[data-open=workpiece]').click();
    await page.locator('#voxel-resolution').fill('0.25');
    await page.locator('#stock-form button[type=submit]').click();
    await page.waitForFunction(() => studio.scene.voxelStock?.resolution === .25 && studio.scene.voxelBaselineReady);
    await page.locator('[data-page=settings]').click();
    await page.locator('#machine-axis-limits').click();
    await page.locator('#limit-X-min').fill('-20');
    await page.locator('#limit-X-max').fill('20');
    await page.locator('#limit-X-source').fill('本地仿真验收');
    await page.locator('#axis-limit-form button').click();
    await page.waitForSelector('#machine-model');
    const selected = 'dmg75-sinumerik-5x';
    const limits = await page.evaluate(() => studio.exportWorkspace().settings.machineAxisLimits);
    assert.deepEqual(limits[selected].X, { min: -20, max: 20, unit: 'mm', source: '本地仿真验收' });
    report.limits = limits;
    await page.keyboard.press('Escape');
    await page.locator('[data-page=cnc]').click();
    for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await page.locator('#' + id).click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => studio.state.alarm || (!studio.state.running && studio.state.progress > 0));
    assert.equal(await page.evaluate(() => studio.state.alarm), '');
    const coords = () => page.locator('[data-position-value]').evaluateAll(values => values.slice(0, 3).map(value => Number(value.textContent)));
    report.supaZeroReadout = await coords();
    assert.deepEqual(report.supaZeroReadout, [0, 0, 0]);
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => studio.state.alarm || (!studio.state.running && studio.state.progress === 1));
    assert.equal(await page.evaluate(() => studio.state.alarm), '');
    const saved = await page.evaluate(() => studio.exportWorkspace());
    assert.equal(saved.checkpoint.materialState.geometry.resolution, .25);
    assert.ok(saved.checkpoint.materialState.removedVoxels > 0);
    report.removedVoxels = saved.checkpoint.materialState.removedVoxels;
    await page.reload();
    await page.waitForFunction(() => window.studio?.state.loaded);
    const restored = await page.evaluate(w => studio.applyWorkspace(w), saved);
    assert.equal(restored.restored, true, JSON.stringify(restored));
    const verify = await page.evaluate(() => studio.exportWorkspace());
    assert.deepEqual(verify.settings.machineAxisLimits, saved.settings.machineAxisLimits);
    assert.deepEqual(verify.checkpoint.materialState, saved.checkpoint.materialState);
    const invalid = structuredClone(saved);
    invalid.settings.machineAxisLimits[selected].X.max = -21;
    assert.equal((await page.evaluate(w => studio.applyWorkspace(w), invalid)).loaded, false);
    assert.deepEqual((await page.evaluate(() => studio.exportWorkspace())).settings.machineAxisLimits, limits);
    assert.deepEqual(report.errors, []);
    report.pass = true;
  } finally {
    await browser.close();
    fs.writeFileSync(path.resolve(__dirname, '../.codex/machine-setup-browser.json'), JSON.stringify(report, null, 2));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
