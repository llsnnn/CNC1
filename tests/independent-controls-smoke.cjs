const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let browser;

(async () => {
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8765/');
  await page.waitForFunction(() => window.studio?.state.loaded);
  await page.evaluate(() => {
    const scene = studio.scene;
    const animate = scene.animateMachine.bind(scene);
    window.animationSamples = [];
    scene.animateMachine = delta => { window.animationSamples.push([delta, scene.spindleRunning, !!scene.axes?.rotor]); animate(delta); };
  });
  await page.locator('[data-page=cnc]').click();
  if(!await page.evaluate(()=>studio.state.machinePower)) { await page.locator('#cnc-power').click(); await page.locator('#cnc-cycle-reset').click(); await page.locator('#cnc-servo').click(); }
  await page.locator('#cnc-spindle').click();
  await page.waitForFunction(() => Math.abs(studio.scene.axes.rotor.rotation.y) > .01, null, { timeout: 10000 });
  const mill = await page.evaluate(() => ({ running: studio.scene.spindleRunning, axis: studio.scene.axes.rotor.rotation.y, frames: studio.scene.renderer.info.render.frame, samples: window.animationSamples.slice(-5) }));
  console.log(`mill ${JSON.stringify(mill)}`);
  assert.ok(Math.abs(mill.axis) > .01);

  await page.locator('#system').selectOption('turn');
  await page.waitForFunction(() => studio.state.loaded && studio.state.system === 'turn');
  await page.locator('#close-drawer').click();
  await page.locator('[data-page=cnc]').click();
  if (await page.locator('#cnc-spindle').getAttribute('aria-pressed') === 'true') {
    if(!await page.evaluate(()=>studio.state.machinePower)) { await page.locator('#cnc-power').click(); await page.locator('#cnc-cycle-reset').click(); await page.locator('#cnc-servo').click(); }
  await page.locator('#cnc-spindle').click();
    await delay(150);
  }
  if(!await page.evaluate(()=>studio.state.machinePower)) { await page.locator('#cnc-power').click(); await page.locator('#cnc-cycle-reset').click(); await page.locator('#cnc-servo').click(); }
  await page.locator('#cnc-spindle').click();
  await page.waitForFunction(() => Math.abs(studio.scene.axes.chuck.rotation.x) > .01, null, { timeout: 10000 });
  const turn = await page.evaluate(() => ({ running: studio.scene.spindleRunning, axis: studio.scene.axes.chuck.rotation.x }));
  console.log(`turn ${JSON.stringify(turn)}`);
  assert.ok(Math.abs(turn.axis) > .01);
  await browser.close();
})().catch(async error => { console.error(error); await browser?.close(); process.exitCode = 1; });
