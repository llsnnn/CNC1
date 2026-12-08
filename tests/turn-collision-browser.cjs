const assert = require('node:assert/strict');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

async function run() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
    page.setDefaultTimeout(45000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8914/');
    await page.waitForFunction(() => window.studio?.state.loaded);
    await page.locator('#system').selectOption('turn');
    await page.waitForFunction(() => studio.state.loaded && studio.state.system === 'turn');
    await page.locator('[data-page=cnc]').click();
    const click = id => page.locator(id).click();
    for (const id of ['#cnc-power', '#cnc-cycle-reset', '#cnc-servo', '[data-mode=REF]', '#cnc-home']) await click(id);
    await page.waitForFunction(() => !studio.state.running && studio.state.referenced[0] && studio.state.referenced[2]);
    await page.evaluate(() => {
      studio.state.speed = 3000;
      studio.state.rapidOverride = 800;
      studio.scene.renderer.setPixelRatio(.65);
      studio.scene.resize();
    });
    await click('[data-mode=AUTO]');
    await click('#cnc-cycle-start');
    await page.waitForFunction(() => !studio.state.running && (studio.state.progress >= 1 || studio.state.collisionStop));
    const auto = await page.evaluate(() => ({ alarm: studio.state.alarm, cut: studio.scene.inspectMaterialRemoval() }));
    assert.equal(auto.alarm, '', JSON.stringify(auto));
    assert.ok(auto.cut.removedVertices > 0);
    console.log('PASS 原车削示例正常完成并去料', JSON.stringify(auto.cut));

    const mdi = async command => {
      await click('[data-mode=MDI]');
      await page.locator('#mdi-input').fill(command);
      await click('#cnc-cycle-start');
      await page.waitForFunction(() => !studio.state.running && (!studio.state.mdiReturn || studio.state.collisionStop));
    };
    await mdi('G0 X100 Z5');
    assert.equal(await page.evaluate(() => studio.state.alarm), '');
    const before = await page.evaluate(() => ({
      point: studio.scene.currentPoint, material: Array.from(studio.scene.turnProfile),
    }));
    await mdi('G0 X8 Z-24');
    const stopped = await page.evaluate(() => ({
      point: studio.scene.currentPoint, material: Array.from(studio.scene.turnProfile),
      alarm: studio.state.alarm, report: studio.state.collisionReport, stop: studio.state.collisionStop,
    }));
    assert.equal(stopped.stop, true, JSON.stringify(stopped));
    assert.match(stopped.alarm, /车床刀杆/);
    assert.equal(stopped.report.target, 'turn-stock');
    assert.ok(stopped.report.fraction > 0 && stopped.report.fraction < 1);
    assert.equal(stopped.report.voxelResolutionMm, null);
    assert.ok(stopped.report.contact.penetrationMm > .02);
    assert.deepEqual(stopped.material, before.material);
    assert.deepEqual(stopped.point, before.point);
    await click('#cnc-cycle-start');
    assert.equal(await page.evaluate(() => studio.state.running), false);
    await click('#cnc-cycle-reset');
    assert.equal(await page.evaluate(() => studio.state.collisionStop), false);
    assert.deepEqual(errors, []);
    console.log('PASS MDI 中途刀杆接触，材料保留、循环锁定和 RESET 生效', JSON.stringify(stopped.report));
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
