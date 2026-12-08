// 日期：2026-11-23；执行者：Codex。验证普通铣床与 CAD 铣床的夹具、刀具和控制器路径。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';
const workspace = { format: 'bo-cnc-workspace', version: 4, system: 'mill',
  program: { name: 'ORIGIN.CNC', text: 'G90 G0 X40 Y20 Z50\nS600 M3\nG1 X60 Y30 Z0 F200\nM30' },
  settings: { stock: [50, 50, 30], shadows: false },
  controller: { setupTool: 1, tools: { 1: { radius: 3, physicalLength: 10, shape: 'flat' } } } };

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader','--use-angle=swiftshader'] });
  const report = { date: new Date().toISOString(), errors: [], alarms: [], pass: false };
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on('pageerror', e => report.errors.push(e.message));
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    const load = async value => {
      const result = await page.evaluate(w => studio.applyWorkspace(w), value);
      assert.equal(result.loaded, true, JSON.stringify(result));
      return result;
    };
    await load(workspace);
    await page.locator('[data-open=workpiece]').click();
    assert.equal(await page.locator('#fixture-boxes').inputValue(), '');
    await page.locator('#fixture-boxes').fill('0 0 55 2 2 2');
    await page.locator('#stock-form button[type=submit]').click();
    const setup = await page.evaluate(() => {
      const { scene } = studio;
      const origin = [scene.fixtureOrigin.x / 2.1, -scene.fixtureOrigin.z / 2.1];
      const tool = scene.tool.userData;
      return { origin, workspace: studio.exportWorkspace(), voxel: scene.voxelMode,
        hasSurface: !!scene.millSurface, edgeMax: Math.max(...tool.fixtureCuttingProfile.map(part => part.upper)),
        holderTip: Math.max(...tool.nonCuttingProfile.map(part => part.upper)), mount: tool.mountOffsetY / 2.1 };
    });
    assert.deepEqual(setup.origin, [50, 25]);
    assert.equal(setup.voxel, false); assert.equal(setup.hasSurface, true);
    assert.ok(Math.abs(setup.holderTip - setup.mount) < 1e-7);
    const [cx, cy] = setup.origin;
    const pathText = `G90 G0 X${cx + 20} Y${cy} Z50`;
    const atStart = () => page.evaluate(({ cx,cy }) => {
      const { state, scene } = studio;
      Object.assign(state, { machinePower: true, servoReady: true, resetRequired: false, controlMode: 'AUTO',
        manual: true, manualPosition: [cx - 20, cy, 50], manualRotary: { A: 0, B: 0, C: 0 } });
      state.referenced.fill(true); scene.setPosition(state.manualPosition);
    }, {cx,cy});
    for (const [model, mode] of [['mill-original','AUTO'],['haas-mill','MDI']]) {
      if (model === 'haas-mill') {
        const saved = setup.workspace;
        saved.machineModels.mill = model;
        saved.settings.machineModels.mill = model;
        saved.controller.tools[1].shape = 'ball';
        const result = await load(saved);
        assert.equal(result.modelId, model);
        const sphere = await page.evaluate(() => !!studio.scene.tool.getObjectByName('mill-ball-tip'));
        assert.equal(sphere, true);
      }
      await atStart();
      if (mode === 'AUTO') {
        await page.evaluate(text => studio.applyFile('FIXTURE.CNC', text + '\nM30'), pathText);
        await page.locator('#play').click();
      } else {
        await page.locator('[data-page=cnc]').click();
        await page.locator('[data-mode=MDI]').click();
        await page.locator('#mdi-input').fill(pathText);
        await page.locator('#cnc-cycle-start').click();
      }
      await page.waitForFunction(() => studio.state.collisionStop && !studio.state.running);
      const result = await page.evaluate(() => ({ report: studio.state.collisionReport, alarm: studio.state.alarm,
        cuts: studio.scene.millSurface.removedVertices }));
      assert.equal(result.report.contact.component, 'cutter');
      assert.equal(result.report.contact.fixtureNumber, 1);
      assert.equal(result.report.method, 'linear-cylindrical-fixture-sweep');
      assert.equal(result.report.sourceLine, 1);
      assert.ok(Math.abs(result.report.contact.tipPositionMm[1]) < 1e-7);
      assert.equal(result.cuts, 0);
      report.alarms.push({ model, mode, ...result });
      if (await page.locator('#drawer').evaluate(el => el.open)) await page.keyboard.press('Escape');
      await page.locator('#reset').click();
    }
    const clear = { ...workspace, settings: { ...workspace.settings, fixtureBoxes: [{ center: [100, 100, -5], size: [5, 10, 10] }] } };
    await load(clear);
    await atStart();
    await page.evaluate(() => studio.applyFile('CLEAR.CNC', 'G90 G0 X50 Y25 Z5\nS800 M3\nG01 Z-2 F1500\nG01 X56 F1500\nM30'));
    await page.locator('#play').click();
    await page.waitForFunction(() => !studio.state.running && studio.state.progress >= 1);
    report.clearCut = await page.evaluate(() => ({ alarm: studio.state.alarm, removedVertices: studio.scene.millSurface.removedVertices }));
    assert.equal(report.clearCut.alarm, '');
    assert.ok(report.clearCut.removedVertices > 0);
    await load(workspace);
    assert.equal(await page.evaluate(() => studio.scene.fixtureBoxes.length), 0);
    assert.deepEqual(report.errors, []); report.pass = true;
    console.log(JSON.stringify(report));
  } finally {
    fs.writeFileSync(path.join(__dirname, '../.codex/mill-fixture-browser-report.json'), JSON.stringify(report, null, 2), 'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
