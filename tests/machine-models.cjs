// 日期：2026-11-17；执行者：Codex。验证机床模型注册、切换、状态保持与过期请求。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.join(root, '.codex', 'machine-models-report.json');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8766/';
const results = [];
const errors = [];
const check = async (name, fn) => {
  try { await fn(); results.push({ name, pass: true }); console.log(`PASS ${name}`); }
  catch (error) { results.push({ name, pass: false, error: error.stack }); console.log(`FAIL ${name}: ${error.message}`); }
};

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.studio?.state.loaded);
  const snapshot = () => page.evaluate(() => {
    const scene = studio.scene;
    const digest = values => {
      if (!values) return null;
      let sum = 0, weighted = 0, min = Infinity, max = -Infinity;
      for (let i = 0; i < values.length; i++) { const value = Number(values[i]); sum += value; weighted += value * ((i % 997) + 1); min = Math.min(min, value); max = Math.max(max, value); }
      return { length: values.length, sum, weighted, min, max };
    };
    return {
      state: { system: studio.state.system, modelId: studio.state.modelId, point: [...(scene.currentPoint || [])], machinePower: studio.state.machinePower },
      model: scene.inspectModel(),
      surface: digest(scene.millSurface?.values),
      profile: digest(scene.turnProfile),
      refs: { stockSame: scene.stock === window.__machineModelRefs?.stock, toolSame: scene.tool === window.__machineModelRefs?.tool, pathSame: scene.path === window.__machineModelRefs?.path, rendererSame: scene.renderer === window.__machineModelRefs?.renderer },
    };
  });
  const refs = await page.evaluate(() => {
    window.__machineModelRefs = { stock: studio.scene.stock, tool: studio.scene.tool, path: studio.scene.path, renderer: studio.scene.renderer };
    return studio.getMachineModels();
  });
  await check('铣削系统注册原铣床与Haas且默认原模型', async () => {
    assert.deepEqual(refs.map(model => model.id), ['mill-original', 'haas-mill']);
    const current = await snapshot();
    assert.equal(current.state.system, 'mill');
    assert.equal(current.model.id, 'mill-original');
    assert.ok(current.model.meshes > 100);
  });
  await check('切换控件只展示兼容模型', async () => {
    await page.locator('[data-page=settings]').click();
    await page.waitForSelector('#machine-model');
    assert.deepEqual(await page.locator('#machine-model option').evaluateAll(options => options.map(option => option.value)), ['mill-original', 'haas-mill']);
    await page.keyboard.press('Escape');
    await page.selectOption('#system', 'turn');
    await page.waitForFunction(() => studio.state.system === 'turn' && studio.state.loaded);
    await page.locator('[data-page=settings]').click();
    await page.waitForSelector('#machine-model');
    assert.deepEqual(await page.locator('#machine-model option').evaluateAll(options => options.map(option => option.value)), ['turn-original']);
    await page.keyboard.press('Escape');
    await page.selectOption('#system', 'mill');
    await page.waitForFunction(() => studio.state.system === 'mill' && studio.state.loaded);
    await page.evaluate(() => { window.__machineModelRefs = { stock: studio.scene.stock, tool: studio.scene.tool, path: studio.scene.path, renderer: studio.scene.renderer }; });
  });
  await check('Haas真实资源切换后保留状态、毛坯去料与对象身份', async () => {
    const before = await snapshot();
    await page.evaluate(() => { studio.scene.setPosition([12, 8, -1]); });
    const cut = await snapshot();
    const result = await page.evaluate(() => studio.switchMachineModel('haas-mill', { notify: false }));
    assert.equal(result.changed, true, JSON.stringify(result));
    const after = await snapshot();
    assert.equal(after.model.id, 'haas-mill');
    assert.equal(after.model.system, 'mill');
    assert.equal(after.state.point.join(','), cut.state.point.join(','));
    assert.deepEqual(after.surface, cut.surface);
    assert.deepEqual(after.refs, cut.refs);
    assert.equal(after.model.relativeTip.length, 3);
    assert.equal(after.model.capabilities.realCAD, true);
    assert.equal(after.model.capabilities.sourceRotor, false);
    assert.equal(after.model.capabilities.manufacturerTravelVerified, false);
    assert.equal(after.model.calibration, 'geometry-reference');
    assert.equal(after.model.mountGap, 0);
    assert.equal(after.model.tablePosition.length, 3);
    assert.equal(after.model.spindleInterfaceScene.length, 3);
    assert.ok(after.model.meshes > 0 && after.model.triangles > 0);
  });
  await check('模型切换期间锁定运动，错误资源保持当前模型', async () => {
    if ((await snapshot()).model.id !== 'haas-mill') await page.evaluate(() => studio.switchMachineModel('haas-mill', { notify: false }));
    const blocked = await page.evaluate(() => { studio.state.running = true; return studio.switchMachineModel('mill-original', { notify: false }); });
    assert.equal(blocked.blocked, true);
    await page.evaluate(() => { studio.state.running = false; });
    const bad = await page.evaluate(() => studio.switchMachineModel('missing-model', { notify: false }));
    assert.ok(bad.error);
    assert.equal((await snapshot()).model.id, 'haas-mill');
  });
  await check('恢复原模型保留共享对象引用并释放/缓存唯一', async () => {
    const result = await page.evaluate(() => studio.switchMachineModel('mill-original', { notify: false }));
    assert.equal(result.changed, true, JSON.stringify(result));
    const after = await snapshot();
    assert.equal(after.model.id, 'mill-original');
    assert.equal(after.model.cachedInstances, 2);
    assert.equal(await page.evaluate(() => studio.scene.stock === window.__machineModelRefs.stock && studio.scene.tool === window.__machineModelRefs.tool && studio.scene.path === window.__machineModelRefs.path && studio.scene.renderer === window.__machineModelRefs.renderer), true);
  });
  await check('快速重复切换不会让过期结果回写', async () => {
    await page.evaluate(() => { localStorage.removeItem('bo-cnc-studio-settings-v2'); });
    const [first, second] = await page.evaluate(() => Promise.all([
      studio.switchMachineModel('haas-mill', { notify: false }),
      studio.switchMachineModel('mill-original', { notify: false }),
    ]));
    assert.ok(first.cancelled || first.error || first.changed === false, JSON.stringify(first));
    assert.equal((await snapshot()).model.id, 'mill-original');
    assert.equal(await page.evaluate(() => studio.state.modelLoading), false);
  });
  await check('连续20次模型切换后无场景对象或程序资源持续叠加', async () => {
    // 各模型可见时实际绘制一次。连续切换后才等帧会遗漏中间模型的首次上传。
    for (const modelId of ['haas-mill', 'mill-original']) {
      await page.evaluate(async id => {
        await studio.switchMachineModel(id, { notify: false });
        studio.scene.render();
      }, modelId);
    }
    const before = await page.evaluate(() => ({ info: { ...studio.scene.renderer.info.memory }, instances: studio.scene.modelInstances.size }));
    for (let index = 0; index < 20; index++) {
      const id = index % 2 ? 'mill-original' : 'haas-mill';
      const result = await page.evaluate(async modelId => {
        const result = await studio.switchMachineModel(modelId, { notify: false });
        studio.scene.render();
        return result;
      }, id);
      assert.equal(result.changed, true, `${id}: ${JSON.stringify(result)}`);
    }
    const after = await page.evaluate(() => ({ info: { ...studio.scene.renderer.info.memory }, instances: studio.scene.modelInstances.size, model: studio.scene.inspectModel() }));
    assert.equal(after.instances, 2);
    assert.ok(after.info.geometries <= before.info.geometries + 5, JSON.stringify({ before, after }));
    assert.ok(after.info.textures <= before.info.textures + 2, `${before.info.textures} -> ${after.info.textures}`);
  });
  const report = { date: new Date().toISOString(), executor: 'Codex', url, results, errors, pass: !errors.length && results.every(result => result.pass) };
  fs.writeFileSync(output, JSON.stringify(report, null, 2), 'utf8');
  await browser.close();
  console.log(`RESULT ${results.filter(result => result.pass).length}/${results.length}; errors=${errors.length}; exit=${report.pass ? 0 : 1}`);
  process.exitCode = report.pass ? 0 : 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
