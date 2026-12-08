// 日期：2026-11-23；执行者：Codex。验证夹具编辑、转台挂接、运行报警和工作区恢复。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8913/';
const workspace = { format: 'bo-cnc-workspace', version: 4, system: 'five-axis',
  program: { name: 'FIXTURE_TEST.MPF', text: 'G0 X24 Y0 Z50\nM30' },
  settings: { stock: [40, 40, 30], voxelResolutionMm: 2 },
  controller: { setupTool: 1, tools: { 1: { radius: 2, cuttingLength: 5, physicalLength: 0, shape: 'flat' } } } };

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const report = { date: new Date().toISOString(), errors: [], pass: false };
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on('pageerror', err => report.errors.push(err.message));
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    const load = async input => {
      const value = await page.evaluate(setup => studio.applyWorkspace(setup), input);
      assert.equal(value.loaded, true, JSON.stringify(value));
      await page.waitForFunction(() => !studio.scene.voxelMode || studio.scene.voxelBaselineReady);
    };
    await load(workspace);
    await page.locator('[data-open=workpiece]').click();
    assert.equal(await page.locator('#fixture-boxes').inputValue(), '');
    await page.locator('#fixture-boxes').fill('12 0 53  1 1 2\n-28 0 -15  10 15 30');
    await page.locator('#stock-form button[type=submit]').click();
    await page.waitForFunction(() => studio.scene.fixtureBoxes.length === 2 && studio.scene.voxelBaselineReady);
    report.rotated = await page.evaluate(async () => {
      const { Vector3 } = await import('three');
      const { machineTipFromPartTip } = await import('./dmg75-kinematics.js');
      const scene = studio.scene, mesh = scene.stock.getObjectByName('fixture-box-1');
      const sample = (A, C) => {
        scene.setPosition([0, 0, 50], { A, B: 0, C });
        return mesh.getWorldPosition(new Vector3());
      };
      const initial = sample(0, 0), tilted = sample(25, 30);
      const rotary = { A: 25, B: 0, C: 30 };
      const pose = { p: machineTipFromPartTip([12, 0, 53], rotary, 30), rotary };
      const contact = scene.inspectNonCuttingToolSweep(pose, pose).collision.contacts[0];
      return { displacement: initial.distanceTo(tilted), restored: sample(0, 0).distanceTo(initial), contact };
    });
    assert.ok(report.rotated.displacement > 10);
    assert.ok(report.rotated.restored < 1e-7);
    assert.equal(report.rotated.contact.fixtureNumber, 1);
    assert.ok(Math.hypot(...report.rotated.contact.tipPositionMm.map((n, i) => n - [12, 0, 53][i])) < 1e-7);
    const run = async () => {
      await page.evaluate(() => {
        Object.assign(studio.state, { machinePower: true, servoReady: true, resetRequired: false,
          controlMode: 'AUTO', manual: true, manualPosition: [0, 0, 50], manualRotary: { A: 0, B: 0, C: 0 } });
        studio.state.referenced.fill(true);
        studio.scene.setPosition(studio.state.manualPosition, studio.state.manualRotary);
        return studio.applyFile('FIXTURE_TEST.MPF', 'G0 X24 Y0 Z50\nM30');
      });
      await page.locator('#play').click();
      await page.waitForFunction(() => studio.state.collisionStop && !studio.state.running);
      const result = await page.evaluate(() => ({ alarm: studio.state.alarm, report: studio.state.collisionReport }));
      assert.equal(result.report.target, 'fixture');
      assert.equal(result.report.contact.component, 'cutter');
      assert.equal(result.report.contact.fixtureNumber, 1);
      assert.match(result.alarm, /第 1 行.*切削刃.*夹具 1/);
      return result;
    };
    report.voxel = await run();
    const saved = await page.evaluate(() => studio.exportWorkspace());
    assert.equal(saved.settings.fixtureBoxes.length, 2);
    await page.locator('#reset').click();
    await load(saved);
    assert.equal(await page.evaluate(() => studio.state.collisionReport.target), 'fixture');
    await page.locator('#reset').click();
    await load({ ...workspace, settings: { ...workspace.settings, fixtureBoxes: saved.settings.fixtureBoxes, sweepOnly: true } });
    report.pathOnly = await run();
    await page.locator('#reset').click();
    await load(workspace);
    assert.equal(await page.evaluate(() => studio.scene.fixtureBoxes.length), 0);
    assert.deepEqual(report.errors, []);
    report.pass = true;
    console.log(JSON.stringify(report));
  } finally {
    fs.writeFileSync(path.join(__dirname, '../.codex/fixture-collision-browser-report.json'), JSON.stringify(report, null, 2), 'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
