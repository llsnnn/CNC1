// 日期：2026-11-12；Codex。本机验证可见对刀、实时模型、切削动画与 Web Audio 输出。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..'), results = [], errors = [], evidence = {};
let browser, page;
const check = async (name, run) => { await run(); results.push({ name, pass: true }); console.log('PASS ' + name); };
const open = async () => { if (!await page.locator('#drawer').evaluate(x => x.open)) await page.locator('[data-page=cnc]').click(); };
const close = async () => { if (await page.locator('#drawer').evaluate(x => x.open)) await page.locator('#close-drawer').click(); };
const click = id => page.locator(id).click();
const focusTool = async () => { if (!await page.evaluate(() => studio.state.controllerToolFocus)) await click('#cnc-tool-view'); };
const range = (id, n) => page.locator(id).evaluate((el, value) => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); }, n);
const boot = async () => {
  await open();
  if (!await page.evaluate(() => studio.state.machinePower)) await click('#cnc-power');
  await click('#cnc-cycle-reset');
  if (!await page.evaluate(() => studio.state.servoReady)) await click('#cnc-servo');
  await click('[data-mode=REF]'); await click('#cnc-home');
  await page.waitForFunction(() => !studio.state.running && studio.state.referenced[0]);
};
const rms = () => page.evaluate(() => {
  const a = studio.getAudio();
  if (!a) return { context: 'missing', rms: 0 };
  const data = new Float32Array(a.analyser.fftSize); a.analyser.getFloatTimeDomainData(data);
  return { context: a.context.state, currentTime: a.context.currentTime, hidden: document.hidden, frames: studio.scene.renderer.info.render.frame, rms: Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length), frequency: a.spindle.frequency.value, spindleGain: a.spindleGain.gain.value, cuttingGain: a.cuttingGain.gain.value, feedGain: a.feedGain.gain.value };
});
const visibleTip = () => page.evaluate(() => {
  const s = studio.scene, canvas = s.renderer.domElement.getBoundingClientRect(), drawer = document.querySelector('#drawer').getBoundingClientRect();
  const p = s.tool.getWorldPosition(s.controls.target.clone()).project(s.camera);
  const x = canvas.x + (p.x + 1) * canvas.width / 2, y = canvas.y + (1 - p.y) * canvas.height / 2;
  return { x, y, canvas: canvas.toJSON(), drawer: drawer.toJSON(), hit: document.elementFromPoint(x, y)?.tagName, modal: document.querySelector('#drawer').matches(':modal'), overflow: document.querySelector('#drawer-body').scrollWidth > document.querySelector('#drawer-body').clientWidth };
});
(async () => {
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8766/');
  await page.waitForFunction(() => window.studio?.state.loaded);
  await page.evaluate(() => { studio.scene.renderer.shadowMap.enabled = false; studio.scene.renderer.setPixelRatio(.6); studio.scene.resize(); });
  if (process.env.BO_CNC_MODEL) {
    await check(`启动时切换模型：${process.env.BO_CNC_MODEL}`, async () => {
      await page.evaluate(id => { window.__requestedModel = id; }, process.env.BO_CNC_MODEL);
      const result = await page.evaluate(id => studio.switchMachineModel(id, { notify: false }), process.env.BO_CNC_MODEL);
      assert.equal(result.changed, true, JSON.stringify(result));
      await page.waitForFunction(() => !studio.state.modelLoading && studio.scene.modelId === window.__requestedModel);
      const model = await page.evaluate(() => studio.scene.inspectModel());
      evidence.model = { requested: process.env.BO_CNC_MODEL, id: model.id, capabilities: model.capabilities, tablePosition: model.tablePosition, spindleInterfaceScene: model.spindleInterfaceScene, relativeTip: model.relativeTip };
      assert.equal(model.id, process.env.BO_CNC_MODEL);
    });
  }
  await check('CNC 面板非模态停靠，刀尖可见且画布可拖动', async () => {
    await boot();
    await focusTool();
    const tip = evidence.desktop = await visibleTip();
    assert.equal(tip.modal, false); assert.equal(tip.overflow, false);
    assert.equal(await page.locator('#cnc-live-readout').isVisible(), true);
    assert.match(await page.locator('#cnc-live-axes').textContent(), /Z 50\.000/);
    assert.ok(tip.x > tip.drawer.right && tip.x < tip.canvas.right && tip.y > tip.canvas.top && tip.y < tip.canvas.bottom, JSON.stringify(tip));
    assert.equal(tip.hit, 'CANVAS');
    const before = await page.evaluate(() => studio.scene.camera.position.toArray());
    await page.mouse.move(tip.x, tip.y); await page.mouse.down(); await page.mouse.move(tip.x + 45, tip.y + 20, { steps: 5 }); await page.mouse.up();
    assert.notDeepEqual(await page.evaluate(() => studio.scene.camera.position.toArray()), before);
    await click('#cnc-tool-view'); await click('#cnc-tool-view');
    await page.screenshot({ path: path.join(root, 'screenshots/live-cnc-mill.png') });
  });
  await check('JOG 与手轮坐标、工作台和刀尖实时联动', async () => {
    await click('[data-mode=JOG]');
    const before = await page.evaluate(() => ({ p: [...studio.state.manualPosition], table: studio.scene.axes.table.position.toArray(), tool: studio.scene.tool.position.toArray() }));
    await click('[data-jog=X][data-direction="1"]'); await click('[data-jog=Z][data-direction="-1"]');
    const after = await page.evaluate(() => ({ p: [...studio.state.manualPosition], table: studio.scene.axes.table.position.toArray(), tool: studio.scene.tool.position.toArray() }));
    assert.equal(after.p[0], before.p[0] + 1); assert.ok(Math.abs(after.table[0] - before.table[0] + 2.1) < 1e-6);
    assert.ok(Math.abs(after.tool[1] - before.tool[1] + 2.1) < 1e-6);
    assert.match(await page.locator('#cnc-live-axes').textContent(), /X 1\.000/);
    await click('[data-mode=HANDLE]'); await click('[data-jog-step="0.01"]'); await click('[data-jog=Y][data-direction="1"]');
    assert.ok(Math.abs(await page.evaluate(() => studio.state.manualPosition[1]) - before.p[1] - .01) < 1e-6);
  });
  await check('手动对刀切入毛坯才产生去料与切削反馈，松开点动后保留主轴声音', async () => {
    await click('[data-mode=MDI]');
    await page.locator('#mdi-input').fill('G21G90G54G0X20Y20Z1');
    await click('#cnc-cycle-start');
    await page.waitForFunction(() => !studio.state.running && !studio.state.mdiReturn);
    await click('[data-mode=HANDLE]'); await click('[data-jog-step="1"]');
    await click('[data-jog=Z][data-direction="-1"]'); await click('[data-jog=Z][data-direction="-1"]');
    assert.equal(await page.evaluate(() => studio.scene.inspectMaterialRemoval().maxDepthMm), 0);
    assert.equal(await page.evaluate(() => studio.scene.cuttingActive), false);
    await click('[data-jog=Z][data-direction="1"]'); await click('[data-jog=Z][data-direction="1"]');
    await click('#cnc-spindle'); await click('[data-mode=JOG]');
    const key = page.locator('[data-jog=Z][data-direction="-1"]');
    await key.scrollIntoViewIfNeeded();
    const box = await key.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      await page.waitForFunction(() => studio.scene.cuttingActive && studio.scene.chips.some(c => c.mesh.visible)
        && studio.getAudio().cuttingGain.gain.value > .02, null, { timeout: 10000 });
      evidence.manualCut = { ...(await rms()), removal: await page.evaluate(() => studio.scene.inspectMaterialRemoval()) };
      assert.ok(evidence.manualCut.removal.maxDepthMm > 0); assert.ok(evidence.manualCut.rms > .0001);
      await page.screenshot({ path: path.join(root, 'screenshots/live-manual-cutting.png') });
    } finally { await page.mouse.up(); }
    await page.waitForTimeout(650);
    assert.equal(await page.evaluate(() => studio.scene.cuttingActive), false);
    assert.equal(await page.evaluate(() => studio.scene.spindleRunning), true);
    await page.waitForFunction(() => studio.getAudio().cuttingGain.gain.value < .0001, null, { timeout: 5000 });
    assert.ok((await rms()).cuttingGain < .0001);
    await click('#cnc-spindle');
    await click('[data-mode=MDI]'); await page.locator('#mdi-input').fill('G90G0Z10');
    await click('#cnc-cycle-start'); await page.waitForFunction(() => !studio.state.running && !studio.state.mdiReturn);
    await click('#cnc-cycle-reset');
  });
  await check('主轴和刀具旋转，声音波形非零，倍率改变音高，静音与音量有效', async () => {
    await click('#cnc-spindle'); await page.waitForTimeout(240);
    await page.waitForFunction(() => studio.getAudio().spindleGain.gain.value > .03);
    const a = evidence.spindle = await rms(); assert.equal(a.context, 'running'); assert.ok(a.rms > .0001, JSON.stringify(a));
    const angle = await page.evaluate(() => [studio.scene.axes.rotor.rotation.y, studio.scene.tool.rotation.y]);
    await page.waitForFunction(previous => studio.scene.axes.rotor.rotation.y !== previous[0] && studio.scene.tool.rotation.y !== previous[1], angle);
    const next = await page.evaluate(() => [studio.scene.axes.rotor.rotation.y, studio.scene.tool.rotation.y]); assert.ok(next.every((n, i) => n !== angle[i]));
    await range('#spindle-override', 150); await page.waitForTimeout(260); assert.ok((await rms()).frequency > a.frequency);
    await click('#cnc-sound'); await page.waitForTimeout(650); assert.ok((await rms()).rms < 1e-5);
    await click('#cnc-sound'); await range('#cnc-volume', 0); await page.waitForTimeout(650); assert.ok((await rms()).rms < 1e-5);
    await range('#cnc-volume', 65); await page.waitForTimeout(300); assert.ok((await rms()).rms > .0001);
    await click('#cnc-spindle');
  });
  await check('冷却液流动，喷口位于实际刀尖，关闭冷却后停止', async () => {
    await click('#cnc-coolant');
    const before = await page.evaluate(() => studio.scene.coolantDrops[0].position.toArray());
    await page.waitForFunction(previous => studio.scene.coolantDrops[0].position.y !== previous[1], before);
    const after = await page.evaluate(() => ({ drop: studio.scene.coolantDrops[0].position.toArray(), jet: studio.scene.coolantJet.position.toArray(), tool: studio.scene.tool.position.toArray() }));
    assert.notDeepEqual(after.drop, before); assert.deepEqual(after.jet, after.tool);
    await click('#cnc-coolant'); assert.equal(await page.evaluate(() => studio.scene.coolantJet.visible), false);
  });
  await check('实际去料产生切屑与切削声音；保持停止切削并保留主轴', async () => {
    await close();
    await page.evaluate(() => studio.applyFile('LIVE-CUT.cnc', 'G21G17G90G54\nG0X20Y20Z6\nS800M3\nG1Z-2F1200\nX60F500\nY60\nX20\nY20\nG0Z10\nM5\nM30'));
    await open(); await click('[data-mode=AUTO]'); await focusTool(); await click('#cnc-cycle-start');
    await page.waitForFunction(() => studio.scene.cuttingActive && studio.scene.chips.some(x => x.mesh.visible), null, { timeout: 30000 });
    await page.waitForTimeout(180); evidence.cut = await rms();
    assert.ok(evidence.cut.cuttingGain > .02, JSON.stringify(evidence.cut)); assert.ok(evidence.cut.rms > .0001);
    assert.ok(await page.evaluate(() => studio.scene.inspectMaterialRemoval().maxDepthMm > 0));
    await page.screenshot({ path: path.join(root, 'screenshots/live-cutting.png') });
    await click('#cnc-stop'); await page.waitForTimeout(550);
    assert.equal(await page.evaluate(() => studio.scene.cuttingActive), false); assert.equal(await page.evaluate(() => studio.scene.spindleRunning), true);
    assert.ok((await rms()).cuttingGain < .0001);
    await click('#cnc-estop'); await page.waitForTimeout(600); assert.ok((await rms()).rms < 1e-5); assert.equal(await page.evaluate(() => studio.scene.spindleRunning), false);
  });
  await check('空走、空运行与锁轴没有切削反馈；M5/M30及掉电停止声音', async () => {
    await click('#cnc-estop'); await click('#cnc-cycle-reset'); await click('#cnc-servo');
    await click('[data-mode=REF]'); await click('#cnc-home'); await page.waitForFunction(() => !studio.state.running);
    const load = async code => { await close(); await page.evaluate(code => studio.applyFile('LIVE-STATE.cnc', code), code); await open(); await click('[data-mode=AUTO]'); };
    const noCut = async mode => {
      await load('G21G17G90G54\nS800M3\nG0X20Y20Z6\nG1Z-2F1500\nX60F1800\nM5\nM30');
      if (mode) await click(mode);
      await click('#cnc-cycle-start'); await page.waitForFunction(() => studio.state.spindleOn);
      await page.waitForTimeout(450);
      assert.equal(await page.evaluate(() => studio.scene.cuttingActive), false);
      assert.ok((await rms()).cuttingGain < .0001);
      assert.equal(await page.evaluate(() => studio.scene.chips.some(chip => chip.mesh.visible)), false);
      await page.waitForFunction(() => !studio.state.running, null, { timeout: 30000 });
      assert.equal(await page.evaluate(() => studio.scene.spindleRunning), false);
      if (mode) assert.equal(await page.evaluate(() => studio.scene.inspectMaterialRemoval().maxDepthMm), 0);
      await page.waitForTimeout(650); assert.ok((await rms()).rms < 1e-5);
      if (mode) await click(mode);
    };
    await load('G21G17G90\nS800M3\nG0X0Y0Z8\nG1X20F1500\nM5\nM30');
    await click('#cnc-cycle-start'); await page.waitForFunction(() => studio.state.spindleOn); await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => studio.scene.cuttingActive), false);
    await page.waitForFunction(() => !studio.state.running); await page.waitForTimeout(650); assert.ok((await rms()).rms < 1e-5);
    await noCut('#cnc-dry-run'); await noCut('#cnc-machine-lock');
    await click('#cnc-spindle'); await click('#cnc-coolant'); await page.waitForTimeout(200);
    assert.ok((await rms()).rms > .0001);
    await click('#cnc-power'); await page.waitForTimeout(650); assert.ok((await rms()).rms < 1e-5);
  });
  await check('两轴车床卡盘和工件共轴旋转，车刀保持在刀架上', async () => {
    await close(); await page.selectOption('#system', 'turn'); await page.waitForFunction(() => studio.state.loaded && studio.state.system === 'turn'); await boot();
    await focusTool(); await click('#cnc-spindle'); await page.waitForTimeout(150);
    const a = await page.evaluate(() => [studio.scene.axes.chuck.rotation.x, studio.scene.stock.rotation.x, studio.scene.tool.rotation.toArray().slice(0, 3)]);
    await page.waitForFunction(previous => studio.scene.axes.chuck.rotation.x !== previous[0], a);
    const b = await page.evaluate(() => [studio.scene.axes.chuck.rotation.x, studio.scene.stock.rotation.x, studio.scene.tool.rotation.toArray().slice(0, 3)]);
    assert.ok(b[0] !== a[0] && b[1] !== a[1]); assert.ok(Math.abs((b[0] - a[0]) - (b[1] - a[1])) < 1e-8); assert.deepEqual(a[2], b[2]);
    assert.equal(await page.evaluate(() => studio.scene.tool.parent === studio.scene.axes.turret), true);
    await page.screenshot({ path: path.join(root, 'screenshots/live-cnc-turn.png') }); await click('#cnc-spindle');
    const carriage = await page.evaluate(() => studio.scene.axes.turret.position.z);
    await click('[data-mode=JOG]'); await click('[data-jog-step="1"]'); await click('[data-jog=X][data-direction="1"]');
    assert.ok(Math.abs(await page.evaluate(() => studio.scene.axes.turret.position.z) - carriage - 1.05) < 1e-6);
    await page.selectOption('#system', 'mill'); await page.waitForFunction(() => studio.state.loaded && studio.state.system === 'mill');
    await page.waitForFunction(() => document.querySelectorAll('.cnc-axis-pad .jog-axis').length === 3);
    assert.match(await page.locator('#drawer-title').textContent(), /0i-M/);
  });
  await check('窄屏操作时机床仍可见、可交互，全部功能保留', async () => {
    await close(); await page.setViewportSize({ width: 375, height: 812 }); await open(); await focusTool();
    const tip = evidence.mobile = await visibleTip(); assert.equal(tip.overflow, false); assert.equal(tip.hit, 'CANVAS');
    assert.ok(tip.y < tip.drawer.top && tip.y > 0 && tip.x > 0 && tip.x < 375, JSON.stringify(tip));
    await page.screenshot({ path: path.join(root, 'screenshots/live-cnc-mobile.png') });
    await click('[data-mode=JOG]'); assert.equal(await page.locator('.cnc-data-key').count() >= 40, true);
    assert.deepEqual(errors, []);
  });
})().catch(e => { results.push({ name: '执行中断', pass: false, error: e.stack }); console.error(e.stack); process.exitCode = 1; }).finally(async () => {
  fs.writeFileSync(path.join(root, 'data/live-machining-report.json'), JSON.stringify({ date: new Date().toISOString(), results, errors, evidence }, null, 2), 'utf8');
  await browser?.close();
});
