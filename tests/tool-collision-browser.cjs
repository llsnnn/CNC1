// 日期：2026-11-23；执行者：Codex。验证五轴刀柄对体素毛坯的静态和扫掠碰撞检查。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const root = path.resolve(__dirname, '..');
const output = path.join(root, '.codex', 'tool-collision-browser-report.json');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8913/';
const workspace = {
  format: 'bo-cnc-workspace', version: 4, system: 'five-axis',
  program: { name: 'COLLISION_TEST.MPF', text: 'G0 X0 Y0 Z20 A0 C0\nM30' },
  settings: { stock: [40, 40, 30], stockShape: 'box', voxelResolutionMm: 1, shadows: false },
  controller: { setupTool: 1, tools: {
    1: { name: '碰撞测试刀具', shape: 'flat', radius: 2, cuttingLength: 5, physicalLength: 0 },
  } },
};

(async () => {
  const report = { date: new Date().toISOString(), executor: 'Codex', url, errors: [], passed: false };
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    const loaded = await page.evaluate(value => studio.applyWorkspace(value), workspace);
    assert.equal(loaded.loaded, true, JSON.stringify(loaded));
    await page.waitForFunction(() => studio.scene.voxelBaselineReady);

    report.static = await page.evaluate(() => {
      const scene = studio.scene;
      scene.makeTool(1, { shape: 'flat', radius: 2, cuttingLength: 5, physicalLength: 0 });
      scene.setPosition([0, 0, -10], { A: 0, B: 0, C: 0 });
      return scene.inspectNonCuttingToolStockCollision();
    });
    assert.equal(report.static.status, 'collision', JSON.stringify(report.static));
    assert.ok(report.static.contacts.some(contact => ['shank', 'holder'].includes(contact.component)));

    report.unavailable = await page.evaluate(() => {
      const { scene } = studio;
      const ready = scene.voxelBaselineReady;
      scene.voxelBaselineReady = false;
      try {
        return scene.inspectNonCuttingToolSweep(
          { p: [0, 0, 20], rotary: { A: 0, C: 0 } },
          { p: [0, 0, -20], rotary: { A: 0, C: 0 } },
        );
      } finally {
        scene.voxelBaselineReady = ready;
      }
    });
    assert.equal(report.unavailable.status, 'unavailable', JSON.stringify(report.unavailable));

    report.sweep = await page.evaluate(() => {
      const scene = studio.scene;
      const saved = [...scene.currentPoint];
      const result = scene.inspectNonCuttingToolSweep(
        { p: [0, 0, 10], rotary: { A: 0, C: 0 } },
        { p: [0, 0, -10], rotary: { A: 0, C: 0 } },
        { spatialStepMm: 1 },
      );
      return { result, saved, restored: [...scene.currentPoint] };
    });
    assert.equal(report.sweep.result.status, 'collision', JSON.stringify(report.sweep.result));
    assert.deepEqual(report.sweep.restored, report.sweep.saved);
    assert.ok(report.sweep.result.sampleCount >= 20);

    report.rotarySweep = await page.evaluate(() => {
      const scene = studio.scene;
      const savedPoint = [...scene.currentPoint];
      const savedRotary = { ...scene.currentRotary };
      const result = scene.inspectNonCuttingToolSweep(
        { p: [0, 0, 0], rotary: { A: 0, B: 0, C: 0 } },
        { p: [0, 0, 0], rotary: { A: 45, B: 0, C: 90 } },
        { spatialStepMm: 1 },
      );
      return { result, savedPoint, savedRotary, restoredPoint: [...scene.currentPoint], restoredRotary: { ...scene.currentRotary } };
    });
    assert.equal(report.rotarySweep.result.status, 'clear', JSON.stringify(report.rotarySweep.result));
    assert.ok(report.rotarySweep.result.sampleCount > 100);
    assert.deepEqual(report.rotarySweep.restoredPoint, report.rotarySweep.savedPoint);
    assert.deepEqual(report.rotarySweep.restoredRotary, report.rotarySweep.savedRotary);

    const runtimeSetup = await page.evaluate(() => {
      const { state, scene } = studio;
      state.machinePower = true;
      state.servoReady = true;
      state.resetRequired = false;
      state.referenced.fill(true);
      state.controlMode = 'AUTO';
      state.manual = true;
      state.manualPosition = [0, 0, 50];
      state.manualRotary = { A: 0, B: 0, C: 0 };
      scene.setPosition(state.manualPosition, state.manualRotary);
      return studio.applyFile('RUNTIME_COLLISION.MPF', 'G0 Z20\nG0 Z-10\nM30');
    });
    assert.equal(runtimeSetup, true);
    await page.locator('#play').click();
    await page.waitForFunction(() => !studio.state.running && studio.state.collisionStop, undefined, { timeout: 20000 });
    report.runtimeAlarm = await page.evaluate(() => ({
      alarm: studio.state.alarm,
      progress: studio.state.progress,
      resumeProgress: studio.state.resumeProgress,
      collisionStop: studio.state.collisionStop,
      collisionReport: studio.state.collisionReport,
      currentPoint: [...studio.scene.currentPoint],
    }));
    assert.match(report.runtimeAlarm.alarm, /体素碰撞筛查.*接触候选/);
    assert.match(report.runtimeAlarm.alarm, /第 2 行/);
    assert.equal(report.runtimeAlarm.collisionReport.sourceLine, 2);
    assert.equal(report.runtimeAlarm.resumeProgress, null);
    assert.ok(report.runtimeAlarm.progress < 1);
    const savedCollisionWorkspace = await page.evaluate(() => studio.exportWorkspace());
    assert.equal(savedCollisionWorkspace.checkpoint.collisionStop, true);
    const restoredPage = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    restoredPage.setDefaultTimeout(30000);
    restoredPage.on('pageerror', error => report.errors.push(error.message));
    await restoredPage.goto(url);
    await restoredPage.waitForFunction(() => window.studio?.state.loaded);
    const restoredCollisionWorkspace = await restoredPage.evaluate(value => studio.applyWorkspace(value), savedCollisionWorkspace);
    assert.equal(restoredCollisionWorkspace.loaded, true, JSON.stringify(restoredCollisionWorkspace));
    assert.equal(await restoredPage.evaluate(() => studio.state.collisionStop), true, '碰撞停止状态必须随工作区恢复');
    assert.match(await restoredPage.evaluate(() => studio.state.alarm), /第 2 行体素碰撞筛查/);
    await restoredPage.locator('#play').click();
    assert.equal(await restoredPage.evaluate(() => studio.state.running), false, '碰撞报警复位前不能继续执行');
    await restoredPage.locator('#reset').click();
    assert.equal(await restoredPage.evaluate(() => studio.state.collisionStop), false);
    await restoredPage.close();
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } finally {
    fs.writeFileSync(output, JSON.stringify(report, null, 2), 'utf8');
    await browser.close();
  }
  console.log(`RESULT ${report.passed ? 'PASS' : 'FAIL'}; errors=${report.errors.length}`);
  process.exitCode = report.passed ? 0 : 1;
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
