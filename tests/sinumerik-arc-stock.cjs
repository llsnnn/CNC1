// 日期：2026-11-23；执行者：Codex。用 AUTO 回放检验圆弧槽形和多圈螺旋的实际切深。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('./operate-actions.cjs');

async function run() {
  const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 820 }, reducedMotion: 'reduce' });
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    const workspace = { format: 'bo-cnc-workspace', version: 4, system: 'five-axis',
      program: { name: 'ARC_STOCK.MPF', text: [
        'G17 G90 G710', 'G0 X20 Y0 Z2', 'S1000 M3', 'G1 Z-3 F600', 'G3 I-20 AR=90 F1200',
        'G0 Z20', 'G2 I0.1 F6000', 'G0 X-5 Y-12 Z2', 'G1 Z0 F600', 'G3 X-12 Y-5 Z-10 I-7 TURN=1 F1200',
        'G0 Z20', 'M30',
      ].join('\n') },
      settings: { stock: [70, 70, 24], stockShape: 'box', voxelResolutionMm: 1, shadows: false },
      controller: { setupTool: 1, workOffsets: { 54: [0, 0, 0] },
        tools: { 1: { name: '圆弧检验平刀', shape: 'flat', radius: 2, cuttingLength: 20, physicalLength: 0 } } } };
    const loaded = await page.evaluate(value => studio.applyWorkspace(value), workspace);
    assert.equal(loaded.loaded, true, JSON.stringify(loaded));
    await page.waitForFunction(() => studio.state.loaded && studio.scene.voxelBaselineReady);
    const samplesMm = [[14.14, 14.14, -1.5], [10, 10, -1.5], [-12, -5, -9], [-12, -19, -4], [-12, -19, -9], [-12, -12, -3]];
    const samples = () => page.evaluate(points => points.map(p => studio.scene.voxelStock.isSolidAt(p)), samplesMm);
    const before = await samples();
    assert.deepEqual(before, [true, true, true, true, true, true]);
    await page.evaluate(() => {
      studio.scene.renderer.setPixelRatio(.6);
      studio.scene.setMachineMode('hidden');
    });
    await page.locator('[data-page=cnc]').click();
    for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await page.locator('#' + id).click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => studio.state.alarm || !studio.state.running && studio.state.progress >= .999999, null, { timeout: 60000 });
    const state = await page.evaluate(() => {
      const { state } = studio;
      const points = state.points.slice(1);
      const expectedSeconds = points.reduce((total, p) => total + p.duration / ((p.rapid ? state.rapidOverride : state.speed) / 100), 0);
      return { issue: state.issue, alarm: state.alarm, progress: state.progress, cut: studio.scene.inspectMaterialRemoval(),
        tinySegments: points.filter(p => p.line === 6 && p.duration < .001).length, elapsed: state.elapsed, expectedSeconds };
    });
    assert.equal(state.issue, null);
    assert.equal(state.alarm, '');
    assert.ok(state.progress >= .999999 && state.cut.removedVoxels > 0);
    assert.ok(state.tinySegments > 100);
    assert.ok(Math.abs(state.expectedSeconds - state.elapsed) < 1e-6,
      `轨迹计时 ${state.expectedSeconds} s，回放 ${state.elapsed} s`);
    const after = await samples();
    assert.deepEqual(after, [false, true, false, false, true, true]);
    const checkpointLimit = await page.evaluate(async () => {
      const saved = studio.exportWorkspace();
      const originalPoints = studio.state.points;
      saved.settings.machineAxisLimits = { [saved.checkpoint.machineModel]: {
        X: { min: -30, max: 15, unit: 'mm', source: '断点回归' },
      } };
      const attempt = await studio.applyWorkspace(saved);
      return { prepared: saved.checkpoint.executionPrepared, attempt, sameTrajectory: studio.state.points === originalPoints };
    });
    assert.equal(checkpointLimit.prepared, true);
    assert.equal(checkpointLimit.attempt.loaded, false);
    assert.match(checkpointLimit.attempt.error, /第 2 行.*X 轴机床坐标 20.*断点回归/);
    assert.equal(checkpointLimit.sameTrajectory, true);
    const report = { date: new Date().toISOString(), program: workspace.program.text, resolutionMm: 1,
      samplesMm, before, after, progress: state.progress,
      removedVoxels: state.cut.removedVoxels, subMillisecondArcSegments: state.tinySegments,
      expectedSeconds: state.expectedSeconds, elapsedSeconds: state.elapsed, issue: state.issue, alarm: state.alarm, checkpointLimit, pass: true };
    fs.writeFileSync(path.join(__dirname, '..', '.codex', '840d-arc-stock.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
