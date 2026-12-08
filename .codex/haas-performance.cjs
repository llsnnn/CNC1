// 日期：2026-11-17；执行者：Codex。记录本机浏览器渲染器的模型加载、切换和帧时间。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const fs = require('node:fs');
const path = require('node:path');
const output = path.resolve(__dirname, 'haas-performance.json');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8766/';
const frameSample = page => page.evaluate(() => new Promise(resolve => {
  const samples = [], start = performance.now(); let previous = start;
  const tick = now => { samples.push(now - previous); previous = now; if (samples.length < 120) requestAnimationFrame(tick); else resolve({ frames: samples.length, elapsedMs: now - start, meanMs: samples.reduce((a, b) => a + b, 0) / samples.length, p95Ms: [...samples].sort((a, b) => a - b)[Math.floor(samples.length * .95) - 1], maxMs: Math.max(...samples) }); };
  requestAnimationFrame(tick);
}));
const memory = page => page.evaluate(() => ({ ...studio.scene.renderer.info.memory, ...studio.scene.renderer.info.render }));
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const result = { date: new Date().toISOString(), executor: 'Codex', url, runtime: 'Edge headless Chromium + SwiftShader software renderer', viewport: { width: 1600, height: 1000 }, errors };
  const initialStart = Date.now(); await page.goto(url); await page.waitForFunction(() => window.studio?.state.loaded); result.initialLoadMs = Date.now() - initialStart; result.initialModel = await page.evaluate(() => studio.scene.inspectModel()); result.initialMemory = await memory(page); result.initialFrames = await frameSample(page);
  const haasStart = Date.now(); const first = await page.evaluate(() => studio.switchMachineModel('haas-mill', { notify: false })); result.firstSwitchMs = Date.now() - haasStart; result.firstSwitch = first; result.haas = await page.evaluate(() => studio.scene.inspectModel()); result.haasMemory = await memory(page); result.haasFrames = await frameSample(page);
  await page.evaluate(() => studio.switchMachineModel('mill-original', { notify: false }));
  const repeats = []; for (let index = 0; index < 20; index++) { const id = index % 2 ? 'mill-original' : 'haas-mill'; const start = Date.now(); const switchResult = await page.evaluate(modelId => studio.switchMachineModel(modelId, { notify: false }), id); repeats.push({ index: index + 1, id, elapsedMs: Date.now() - start, result: switchResult, memory: await memory(page) }); }
  result.repeats = repeats; result.finalMemory = await memory(page); result.finalFrames = await frameSample(page); result.pass = !errors.length && first?.changed === true && repeats.every(item => item.result?.changed === true);
  fs.writeFileSync(output, JSON.stringify(result, null, 2), 'utf8'); console.log(`RESULT pass=${result.pass} initial=${result.initialLoadMs}ms firstSwitch=${result.firstSwitchMs}ms frameMean=${result.haasFrames.meanMs.toFixed(3)}ms memory=${JSON.stringify(result.finalMemory)}`); await browser.close(); process.exitCode = result.pass ? 0 : 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
