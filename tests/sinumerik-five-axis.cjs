// 日期：2026-11-18；执行者：Codex。验证 SINUMERIK/DMG75 页面选择、六次换刀和 A/C 联动。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { inspectAssembly, assertAssembly, doorState, assertDoor } = require('./dmu75-assembly.cjs');
const { referenceAxes } = require('./operate-actions.cjs');

const root = path.resolve(__dirname, '..');
const output = path.join(root, '.codex', 'sinumerik-five-axis-report.json');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8766/';
const results = [], errors = [], measurements = {};
const captures = path.join(root, 'screenshots');
const check = async (name, action) => {
  try { await action(); results.push({ name, pass: true }); console.log(`PASS ${name}`); }
  catch (error) { results.push({ name, pass: false, error: error.stack }); console.log(`FAIL ${name}: ${error.message}`); }
};

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.studio?.state.loaded);

  await check('五轴入口加载 SINUMERIK profile 与 DMG75 CAD 资源', async () => {
    await page.selectOption('#system', 'five-axis');
    await page.waitForFunction(() => studio.state.system === 'five-axis' && studio.state.loaded);
    const snapshot = await page.evaluate(() => ({
      state: { profile: studio.state.controllerProfile, name: studio.state.name, issue: studio.state.issue, points: studio.state.points.length },
      model: studio.scene.inspectModel(),
    }));
    assert.equal(snapshot.state.profile, 'sinumerik-840dsl');
    assert.equal(snapshot.state.name, 'DMU75_DEMO.MPF');
    assert.equal(snapshot.state.issue, null);
    assert.equal(snapshot.model.id, 'dmg75-sinumerik-5x');
    assert.equal(snapshot.model.toolMagazineSlots, null);
    assert.equal(snapshot.model.calibration, 'NX-assembly');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'assets/machines/dmg75/assembly.json'), 'utf8'));
    assert.equal(snapshot.model.sourceEntities, manifest.geometry.nodeCount);
    assert.equal(snapshot.model.triangles, manifest.geometry.triangleCount);
    assert.ok(snapshot.model.mountGap < 1e-4);
    assert.equal(snapshot.model.capabilities.requiresCalibration, true);
    assert.match(await page.locator('.scene-watermark').innerText(), /SINUMERIK/i);
    assert.doesNotMatch(await page.locator('#project-name').innerText(), /三轴|FANUC|0iM/i);
    await page.locator('#fit-view').click();
    await page.screenshot({path: path.join(captures, 'dmu75-nx-assembly.png')});
  });

  await check('总装实体跟随 Y/X/Z 滑座和 A/C 转心，刀柄实际上端与主轴底面重合', async () => {
    measurements.assembly = await inspectAssembly(page);
    assertAssembly(measurements.assembly);
  });

  await check('840D sl 操作区、五轴实际值与总装舱门开合', async () => {
    await page.locator('[data-page=cnc]').click();
    const console = page.locator('.sinumerik-console');
    await console.waitFor();
    assert.match(await console.innerText(), /SINUMERIK.*840D sl/i);
    assert.doesNotMatch(await page.locator('#drawer').innerText(), /FANUC|按0i|MODE MEM/i);
    assert.equal(await console.locator('[data-mode=MDI]').innerText(), 'MDA');
    for (const axis of ['X','Y','Z','A','C']) assert.equal(await console.locator('[data-position-value='+axis+']').isVisible(), true);
    await console.locator('#operate-menu-select').click();
    await console.locator('[data-operate-area=parameter]').click();
    await console.locator('#operate-machine').click();
    const closed = await doorState(page);
    await page.locator('#door-toggle').click();
    await page.waitForFunction(()=>studio.scene.inspectModel().doorAngleDeg > 54.98);
    const open = await doorState(page);
    await page.locator('#door-toggle').click();
    await page.waitForFunction(()=>studio.scene.inspectModel().doorAngleDeg < .02);
    const restored = await doorState(page);
    measurements.door = {closed,open,restored};
    assertDoor(closed, open, restored);
    await page.locator('.sinumerik-console').evaluate(node => node.scrollIntoView({block:'start'}));
    await page.screenshot({path:path.join(captures, 'dmu75-sinumerik-panel.png')});
    await page.locator('#close-drawer').click();
  });

  await check('六刀 NC 执行完成六次换刀且状态回到 T1', async () => {
    await page.locator('[data-page=cnc]').click();
    await page.locator('#cnc-power').click();
    await page.locator('#cnc-cycle-reset').click();
    await page.locator('#cnc-servo').click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    const ready = await page.evaluate(() => ({ mode: studio.state.controlMode, power: studio.state.machinePower,
      servo: studio.state.servoReady, resetRequired: studio.state.resetRequired, emergencyStop: studio.state.emergencyStop,
      loaded: studio.state.loaded, modelLoading: studio.state.modelLoading, referenced: studio.state.referenced,
      running: studio.state.running, disabled: document.querySelector('#cnc-cycle-start').disabled }));
    assert.equal(ready.disabled, false, JSON.stringify(ready));
    await page.evaluate(() => {
      window.__dmgToolChangeFrames = [];
      window.__dmgToolChangeSampling = true;
      const sample = () => {
        if (!window.__dmgToolChangeSampling) return;
        const scene = studio.scene, change = scene.inspectToolChange();
        if (change.active) window.__dmgToolChangeFrames.push({ phase: change.phase,
          mountGap: scene.inspectModel().mountGap, spindle: scene.spindleRunning, coolant: scene.coolantOn });
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => !studio.state.running && studio.scene.inspectToolChange().history.length === 6, null, { timeout: 120000 });
    const snapshot = await page.evaluate(() => ({
      tool: studio.scene.mountedTool,
      history: studio.scene.inspectToolChange().history,
      magazineSlots: studio.scene.inspectToolChange().magazineSlots,
      alarm: studio.state.alarm,
      frames: (window.__dmgToolChangeSampling = false, window.__dmgToolChangeFrames),
    }));
    assert.deepEqual(snapshot.history.map(change => [change.fromTool, change.toTool]), [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 1]]);
    assert.equal(snapshot.tool, 1);
    assert.equal(snapshot.magazineSlots, null);
    assert.equal(snapshot.alarm, '');
    assert.ok(new Set(snapshot.frames.map(frame => frame.phase)).size >= 3, '六次换刀应有可观察的阶段动画');
    assert.ok(snapshot.frames.every(frame => frame.mountGap < .001), '换刀期间刀柄顶面始终贴合主轴安装面');
    assert.ok(snapshot.frames.every(frame => !frame.spindle && !frame.coolant), '换刀期间主轴和冷却应关闭');
    measurements.toolChanges = {history:snapshot.history, phases:[...new Set(snapshot.frames.map(frame=>frame.phase))], frameCount:snapshot.frames.length};
  });

  await check('A/C 轨迹把 CAD 台面、毛坯和刀路同步到同一姿态', async () => {
    await page.evaluate(() => studio.applyFile('POSE_AC.MPF', `%_N_POSE_AC_MPF
G710 G90 G0 X0 Y0 Z50 A0 C0
G1 X10 Y20 Z30 A15 C90 F1000
G91 G1 X1 A5 C-10
M30`));
    await page.locator('[data-page=cnc]').click();
    await page.locator('#cnc-cycle-reset').click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    const ready = await page.evaluate(() => ({ mode: studio.state.controlMode, power: studio.state.machinePower,
      servo: studio.state.servoReady, resetRequired: studio.state.resetRequired, emergencyStop: studio.state.emergencyStop,
      loaded: studio.state.loaded, modelLoading: studio.state.modelLoading, referenced: studio.state.referenced,
      running: studio.state.running, disabled: document.querySelector('#cnc-cycle-start').disabled }));
    assert.equal(ready.disabled, false, JSON.stringify(ready));
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => !studio.state.running && studio.scene.currentRotary.A === 20 && studio.scene.currentRotary.C === 80, null, { timeout: 30000 });
    const result = await page.evaluate(async () => {
      const {Vector3} = await import('three');
      const scene = studio.scene;
      scene.machine.updateMatrixWorld(true);
      scene.stock.updateMatrixWorld(true);
      scene.path.updateMatrixWorld(true);
      const equals = (left, right) => left.elements.every((value, index) => Math.abs(value - right.elements[index]) < 1e-8);
      return {
        rotary: { ...scene.currentRotary },
        point: [...scene.currentPoint],
        sharedTransform: equals(scene.axes.table.matrixWorld, scene.stock.matrixWorld) && equals(scene.axes.table.matrixWorld, scene.path.matrixWorld),
        tipPathGap: (() => {
          const line = scene.path.children.find(object => object.isLine);
          const vertices = line.geometry.attributes.position;
          const vertex = new Vector3().fromBufferAttribute(vertices,vertices.count-1);
          return line.localToWorld(vertex).distanceTo(scene.tool.getWorldPosition(new Vector3()));
        })(),
        axes: { A: document.querySelector('#axis-a').textContent, C: document.querySelector('#axis-c').textContent },
      };
    });
    assert.deepEqual(result.rotary, { A: 20, B: 0, C: 80 });
    assert.deepEqual(result.point, [11, 20, 30]);
    assert.equal(result.sharedTransform, true);
    assert.ok(result.tipPathGap < .01, '刀路终点和实际刀尖世界位置应一致');
    measurements.trajectory = result;
    assert.match(result.axes.A, /20\.000/);
    assert.match(result.axes.C, /80\.000/);
    await page.locator('#door-toggle').click();
    await page.waitForFunction(()=>studio.scene.inspectModel().doorAngleDeg>54.98);
    await page.locator('#close-drawer').click();
    await page.locator('#dmu-spindle-view').click();
    assert.equal(await page.locator('#cnc-tool-view').getAttribute('aria-pressed'), 'true');
    await page.locator('.sinumerik-console').evaluate(node => node.scrollIntoView({block:'start'}));
    await page.screenshot({path:path.join(captures, 'dmu75-spindle-table.png')});
  });

  const report = { date: new Date().toISOString(), executor: 'Codex', url, results, errors, measurements, pass: !errors.length && results.every(result => result.pass) };
  fs.writeFileSync(output, JSON.stringify(report, null, 2), 'utf8');
  await browser.close();
  console.log(`RESULT ${results.filter(result => result.pass).length}/${results.length}; errors=${errors.length}; exit=${report.pass ? 0 : 1}`);
  process.exitCode = report.pass ? 0 : 1;
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
