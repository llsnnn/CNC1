// 日期：2026-11-21；执行者：Codex。实际文件导入与面板运行回归。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('./operate-actions.cjs');

const root = path.resolve(__dirname, '..');
const demo = path.join(root, 'demo');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8879/';
const report = { date: new Date().toISOString(), executor: 'Codex', url, errors: [], passed: false };

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' });
  try {
    page.setDefaultTimeout(45000);
    await page.route('**/api/voxel-gpu', route => route.fulfill({ json: { available: false, reason: 'CPU browser fixture' } }));
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    page.on('response', response => { if (response.status() >= 400) report.errors.push(`${response.status()} ${response.url()}`); });
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    const source = fs.readdirSync(demo).find(name => name.startsWith('NX2212') && /\.mpf$/i.test(name));
    await page.locator('#file-input').setInputFiles(path.join(demo, source));
    await page.waitForFunction(name => studio.state.name === name && studio.state.system === 'five-axis' && studio.state.loaded && !!studio.state.issue, source);
    report.original = await page.evaluate(() => ({ issue: studio.state.issue, namedTool: studio.state.text.includes('T="点钻-6"') }));
    assert.equal(report.original.namedTool, true);
    assert.match(report.original.issue, /第 32 行：.*D14/);
    console.log('PASS 原始 GBK 程序通过第 31 行 SUPA，下一行提示缺少 D14');
    const backdrop = page.locator('#drawer-backdrop');
    if (await backdrop.isVisible()) await backdrop.click({ position: { x: 5, y: 5 } });

    await page.locator('#file-input').setInputFiles(path.join(demo, 'FIVE_AXIS_NATIVE.bo-cnc.json'));
    await page.waitForFunction(() => studio.state.name === 'FIVE_AXIS_NATIVE.MPF' && studio.state.loaded && studio.scene.voxelBaselineReady);
    assert.equal(await page.evaluate(() => studio.state.issue), null);
    await page.evaluate(() => {
      studio.scene.renderer.setPixelRatio(.65);
      studio.scene.setMachineMode('hidden');
    });
    await page.locator('[data-page=cnc]').click();
    await page.locator('#operate-menu-select').click();
    await page.locator('[data-operate-area=parameter]').click();
    await page.getByRole('button', { name: '零点偏移', exact: true }).click();
    const z = page.getByRole('spinbutton', { name: 'SUPA Z 原点' });
    assert.equal(await z.inputValue(), '436');
    await z.fill('435');
    await page.locator('#machine-origin-form').getByRole('button', { name: '保存原点' }).click();
    assert.deepEqual(await page.evaluate(() => studio.exportWorkspace().controller.machineOrigin), [0, 0, 435]);
    assert.equal(await page.evaluate(() => studio.state.issue), null);
    await page.getByRole('button', { name: '使用仿真默认' }).click();
    assert.equal(await z.inputValue(), '436');
    assert.equal(await page.evaluate(() => studio.exportWorkspace().controller.machineOrigin), null);
    const reportPark = await page.evaluate(() => {
      const { scene, state } = studio;
      const point = state.points.find(point => point.machineCoordinates);
      const pose = { ...scene.modelSyncState(), point: point.p, toolMountOffset: 334 + point.toolLength * 2.1, toolLift: 96 };
      scene.modelAdapter.validateState(pose);
      return { tip: point.p[2], toolLength: point.toolLength, noseAboveTable: point.p[2] + point.toolLength + 30 + 334 / 2.1 };
    });
    assert.ok(Math.abs(reportPark.noseAboveTable - 625.0476190476) < 1e-6);
    report.park = reportPark;
    console.log('PASS 仿真默认、手动原点和恢复默认均生效，包含换刀抬升的回退位置通过 CAD 导轨校验');

    await page.locator('#operate-machine').click();
    for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await page.locator('#' + id).click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => studio.state.alarm || studio.state.controllerMessage === '点钻：两个孔');
    assert.equal(await page.evaluate(() => studio.state.alarm), '');
    await page.locator('[data-controller-message]').filter({ hasText: '点钻：两个孔' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('#cnc-cycle-pause').click();
    const saved = await page.evaluate(() => studio.exportWorkspace());
    assert.deepEqual(saved.checkpoint.executionStart.machineOrigin, [0, 0, 436]);
    await page.reload();
    await page.waitForFunction(() => window.studio?.state.loaded);
    const restored = await page.evaluate(workspace => studio.applyWorkspace(workspace), saved);
    assert.equal(restored.loaded, true, JSON.stringify(restored));
    assert.equal(restored.restored, true, JSON.stringify(restored));
    assert.equal(await page.evaluate(() => studio.state.running), false);
    await page.locator('[data-page=cnc]').click();
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => studio.state.alarm || (!studio.state.running && studio.state.progress >= 1), null, { timeout: 65000 });
    report.replay = await page.evaluate(() => ({ progress: studio.state.progress, alarm: studio.state.alarm,
      message: studio.state.controllerMessage, removed: studio.scene.inspectMaterialRemoval().removedVoxels }));
    assert.equal(report.replay.alarm, '');
    assert.equal(report.replay.progress, 1);
    assert.equal(report.replay.message, '');
    assert.ok(report.replay.removed > 0);
    assert.deepEqual(report.errors, []);
    console.log(`PASS 运行消息、保存/恢复与结束清除；去除 ${report.replay.removed} 个体素`);
    report.passed = true;
  } catch (error) {
    report.lastState = await page.evaluate(() => {
      if (!window.studio) return null;
      const { state, scene } = studio;
      return { running: state.running, progress: state.progress, elapsed: state.elapsed, alarm: state.alarm,
        mode: state.controlMode, message: state.controllerMessage, toolChange: scene.inspectToolChange(), material: scene.inspectMaterialRemoval() };
    }).catch(() => null);
    report.failure = error.stack || error.message;
    console.error(report.failure);
    process.exitCode = 1;
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(root, '.codex', 'sinumerik-native-workspace-report.json'), JSON.stringify(report, null, 2));
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
