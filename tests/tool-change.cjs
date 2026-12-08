// 日期：2026-11-17；执行者：Codex。真实浏览器验证 T 预选、M6 动画及控制状态联动。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8767/';
const results = [], errors = [], evidence = {};
let browser, page;
const check = async (name, action) => {
  try { await action(); results.push({ name, pass: true }); console.log(`PASS ${name}`); }
  catch (error) {
    results.push({ name, pass: false, error: error.stack }); console.log(`FAIL ${name}: ${error.message}`);
    try { (evidence.failures ||= []).push({ name, snapshot: await snapshot(), frames: await finishCollect() }); } catch { /* 保留原始验证错误。 */ }
  }
};
const click = selector => page.locator(selector).click();
const open = async () => { if (!await page.locator('#drawer').evaluate(element => element.open)) await click('[data-page=cnc]'); };
const mdi = async (code, wait = true) => {
  await open(); await click('[data-mode=MDI]'); await page.locator('#mdi-input').fill(code); await click('#cnc-cycle-start');
  if (wait) await page.waitForFunction(() => !studio.state.running && !studio.state.mdiReturn, null, { timeout: 30000 });
};
const snapshot = () => page.evaluate(() => {
  const scene = studio.scene;
    const surface = scene.millSurface?.values;
    let surfaceHash = null;
    if (surface) {
      let hash = 2166136261;
      const bytes = new Uint8Array(surface.buffer, surface.byteOffset, surface.byteLength);
      for (const value of bytes) hash = Math.imul(hash ^ value, 16777619) >>> 0;
      surfaceHash = `${surface.length}:${hash.toString(16)}`;
    }
  return {
    state: { tool: studio.state.modal.tool, running: studio.state.running, progress: studio.state.progress,
      spindle: studio.state.spindleOn, coolant: studio.state.coolantOn, point: [...scene.currentPoint] },
    change: scene.inspectToolChange?.() || null,
    model: scene.inspectModel(),
    spindleInterfaceY: scene.axes.spindle ? scene.axes.spindle.getWorldPosition(scene.controls.target.clone()).y + (scene.axes.spindle.userData.noseY || 0) : null,
    toolPosition: scene.tool.position.toArray(), toolVisible: scene.tool.visible,
    removal: scene.inspectMaterialRemoval(),
    surfaceHash,
  };
});
const collect = () => page.evaluate(() => {
  window.__toolChangeFrames = [];
  window.__toolChangeSampling = true;
  const frame = () => {
    if (!window.__toolChangeSampling) return;
    const scene = studio.scene, change = scene.inspectToolChange?.();
    const toolTip = scene.tool.getWorldPosition(scene.controls.target.clone());
    const spindle = scene.axes.spindle?.getWorldPosition(scene.controls.target.clone());
    window.__toolChangeFrames.push({ time: performance.now(), change, point: [...scene.currentPoint],
      progress: studio.state.progress, spindle: scene.spindleRunning, coolant: scene.coolantOn,
      tool: studio.state.modal.tool, position: scene.tool.position.toArray(), visible: scene.tool.visible,
      spindleInterfaceY: spindle ? spindle.y + (scene.axes.spindle.userData.noseY || 0) : null,
      retractOffsetY: scene.toolChange?.offsetY || 0,
      mountGap: spindle ? spindle.y + (scene.axes.spindle.userData.noseY || 0) - toolTip.y - (scene.tool.userData.mountOffsetY || 0) : null });
    if (window.__toolChangeFrames.length > 3000) window.__toolChangeFrames.shift();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
});
const finishCollect = () => page.evaluate(() => { window.__toolChangeSampling = false; return window.__toolChangeFrames; });

(async () => {
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(url); await page.waitForFunction(() => studio?.state.loaded);
  await page.evaluate(() => { studio.scene.renderer.shadowMap.enabled = false; studio.scene.renderer.setPixelRatio(.75); studio.scene.resize(); });
  await open(); await click('#cnc-power'); await click('#cnc-cycle-reset'); await click('#cnc-servo');
  await click('[data-mode=REF]'); await click('#cnc-home');
  await page.waitForFunction(() => !studio.state.running && studio.state.referenced.every(Boolean));

  await check('T2 只预选，不提前更换装配或移动轴', async () => {
    const before = await snapshot(); await mdi('T2'); const after = await snapshot();
    assert.equal(after.state.tool, before.state.tool);
    assert.deepEqual(after.state.point, before.state.point);
    assert.deepEqual(after.toolPosition, before.toolPosition);
    assert.equal(after.change?.active, false);
    evidence.preselect = { before, after };
  });

  await check('原铣床 M6 分阶段换刀，轴等待、辅助停止、模型切换锁定且最终挂点正确', async () => {
    await mdi('S1200 M3 M8');
    const before = await snapshot(); await collect(); await mdi('M6\nG91 G0 X5', false);
    await page.waitForFunction(() => studio.scene.inspectToolChange?.().active, null, { timeout: 10000 });
    const blocked = await page.evaluate(() => studio.switchMachineModel('haas-mill', { notify: false }));
    assert.equal(blocked.blocked, true);
    await page.waitForFunction(() => !studio.state.running && !studio.state.mdiReturn, null, { timeout: 30000 });
    const frames = await finishCollect(), after = await snapshot(), active = frames.filter(frame => frame.change?.active);
    assert.ok(active.length >= 5, `只采集到${active.length}个换刀帧`);
    assert.ok(new Set(active.map(frame => frame.change.phase)).size >= 3, '必须具有可观察的多阶段动画');
    assert.ok(active.every(frame => !frame.spindle && !frame.coolant));
    assert.ok(active.filter(frame => frame.change.phase === 'retract' || frame.change.phase === 'engage').every(frame => Math.abs(frame.mountGap) < 1e-6), '抬升/夹紧阶段刀柄必须跟随主轴接口');
    assert.ok(active.every(frame => Math.abs(frame.point[0] - before.state.point[0]) < 1e-6), '后续X移动须等待换刀结束');
    assert.equal(after.state.tool, 2); assert.equal(after.change.active, false);
    assert.ok(Math.abs(after.state.point[0] - before.state.point[0] - 5) < 1e-6);
    assert.ok(Math.abs(after.model.relativeTip[0] - after.state.point[0]) < 1e-6);
    assert.equal(after.toolVisible, true);
    evidence.originalMill = { before, after, frames, blocked };
  });

  await check('Haas M6 使用同一状态机，换刀后挂点和去料表面正确', async () => {
    await page.waitForTimeout(180);
    const switched = await page.evaluate(() => studio.switchMachineModel('haas-mill', { notify: false }));
    assert.equal(switched.changed, true, JSON.stringify(switched));
    await page.evaluate(() => {
      const scene = studio.scene;
      scene.setSpindleRunning(true);
      scene.updateManualCut([10, 10, 1], [10, 10, -1], 2, 3);
      scene.setSpindleRunning(false);
    });
    const before = await snapshot(); await collect(); await mdi('T3 M6', false);
    assert.ok(before.removal.removedVertices > 0, '换刀前必须先建立真实去料面，不能只验证未加工毛坯');
    await page.waitForFunction(() => studio.scene.inspectToolChange?.().active, null, { timeout: 10000 });
    await page.screenshot({ path: path.join(root, 'screenshots/tool-change-haas-active.png') });
    await page.waitForFunction(() => !studio.state.running && !studio.state.mdiReturn, null, { timeout: 30000 });
    const frames = await finishCollect(), after = await snapshot(), active = frames.filter(frame => frame.change?.active);
    assert.ok(active.length >= 5);
    assert.ok(new Set(active.map(frame => frame.change.phase)).size >= 3);
    assert.ok(new Set(active.map(frame => Number(frame.change.magazineRotation).toFixed(5))).size >= 2, 'Haas CAD 刀库应按分度轴旋转');
    assert.ok(active.filter(frame => frame.change.phase === 'retract' || frame.change.phase === 'engage').every(frame => Math.abs(frame.mountGap) < 1e-6), 'Haas 抬升/夹紧阶段刀柄必须跟随主轴接口');
    assert.deepEqual(after.removal, before.removal);
    assert.equal(after.surfaceHash, before.surfaceHash, '换刀不得重置或改变已加工高度场');
    assert.equal(after.state.tool, 3); assert.equal(after.change.active, false);
    assert.ok(Math.abs(after.model.mountGap) < 1e-6);
    after.model.relativeTip.forEach((value, index) => assert.ok(Math.abs(value - after.state.point[index]) < 1e-6));
    assert.equal(after.toolVisible, true);
    evidence.haas = { before, after, frames };
    await page.screenshot({ path: path.join(root, 'screenshots/tool-change-haas-complete.png') });
  });

  await check('换刀保持冻结动画，继续完成后不会重复换刀', async () => {
    await collect(); await mdi('T1 M6', false);
    await page.waitForFunction(() => studio.scene.inspectToolChange?.().active, null, { timeout: 10000 });
    await click('#cnc-stop'); const held = await snapshot(); await page.waitForTimeout(250); const still = await snapshot();
    assert.equal(still.change.phase, held.change.phase);
    assert.equal(still.change.progress, held.change.progress);
    await click('#cnc-cycle-start');
    await page.waitForFunction(() => !studio.state.running && !studio.state.mdiReturn, null, { timeout: 30000 });
    const after = await snapshot(); assert.equal(after.state.tool, 1); assert.equal(after.change.active, false);
    evidence.hold = { held, still, after, frames: await finishCollect() };
  });

  await check('换刀中复位撤销任务后刀号、实际装刀和挂点保持一致', async () => {
    await mdi('T2 M6', false);
    await page.waitForFunction(() => studio.scene.inspectToolChange?.().active && studio.scene.inspectToolChange().progress > .1, null, { timeout: 10000 });
    const before = await snapshot(); await click('#cnc-cycle-reset'); const after = await snapshot();
    assert.equal(after.change.active, false);
    assert.equal(after.state.tool, after.change.mountedTool, '复位后逻辑刀号必须等于实际仍装在主轴上的刀具');
    assert.equal(after.toolVisible, true);
    assert.ok(Math.abs(after.model.mountGap) < 1e-6);
    evidence.reset = { before, after };
  });

  await check('T5 换刀保持真实刀号，UI和实际几何不静默回退到T1', async () => {
    await mdi('T5 M6'); const after = await snapshot();
    assert.equal(after.state.tool, 5); assert.equal(after.change.mountedTool, 5);
    assert.equal(await page.evaluate(() => studio.scene.tool.userData.toolNumber), 5);
    assert.match(await page.locator('#tool-id').textContent(), /05/);
    evidence.tool5 = after;
  });

  await check('实际刀长变化时固定主轴机械接口，刀尖和显示挂点同步更新', async () => {
    await page.evaluate(() => { studio.state.controllerData.tools[6].physicalLength = 40; studio.state.controllerData.tools[6].radius = 7.5; });
    const before = await snapshot(); await collect(); await mdi('T6 M6'); const frames = await finishCollect(), after = await snapshot();
    assert.equal(after.state.tool, 6); assert.equal(after.change.mountedTool, 6);
    assert.ok(Math.abs(after.state.point[2] - before.state.point[2] + 40) < 1e-6);
    assert.ok(Math.abs(after.spindleInterfaceY - before.spindleInterfaceY) < 1e-6, '刀长变化不能改变主轴机械坐标');
    const active = frames.filter(frame => frame.change?.active);
    assert.ok(active.length >= 5);
    assert.ok(active.every(frame => Math.abs(frame.spindleInterfaceY - before.spindleInterfaceY - frame.retractOffsetY) < 1e-6), '装入长刀不能让主轴箱在交换时跳动');
    assert.ok(Math.abs(after.model.mountGap) < 1e-6);
    evidence.physicalLength = { before, after, frames };
  });

  assert.deepEqual(errors, []);
})().catch(async error => {
  if (page) {
    try { evidence.failure = { snapshot: await snapshot(), frames: await finishCollect() }; } catch { /* 保留原始验证错误。 */ }
  }
  results.push({ name: '执行中断', pass: false, error: error.stack }); console.error(error.stack || error); process.exitCode = 1;
}).finally(async () => {
  fs.writeFileSync(path.join(root, 'data/tool-change-report.json'), JSON.stringify({ date: new Date().toISOString(), executor: 'Codex', url, results, errors, evidence }, null, 2), 'utf8');
  await browser?.close();
  if (errors.length || results.some(result => !result.pass)) process.exitCode = 1;
  console.log(`RESULT ${results.filter(result => result.pass).length}/${results.length}; errors=${errors.length}`);
});
