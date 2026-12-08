// 日期：2026-11-17；执行者：Codex。验证模型资源和本地持久化异常的可恢复行为。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8766/';
const results = [];
const errors = [];
const check = async (name, fn) => {
  try { await fn(); results.push({ name, pass: true }); console.log(`PASS ${name}`); }
  catch (error) { results.push({ name, pass: false, error: error.stack }); console.log(`FAIL ${name}: ${error.message}`); }
};

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('ERR_FAILED')) errors.push(message.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.studio?.state.loaded);
  await page.evaluate(() => { localStorage.removeItem('bo-cnc-studio-settings-v2'); });

  await check('损坏配置文件失败后保留原模型', async () => {
    await page.route('**/assets/machines/haas/config.json', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"schemaVersion":999}' }));
    const result = await page.evaluate(() => studio.switchMachineModel('haas-mill', { notify: false }));
    assert.equal(result.changed, false, JSON.stringify(result));
    assert.ok(result.error);
    assert.equal(await page.evaluate(() => studio.scene.modelId), 'mill-original');
    await page.unroute('**/assets/machines/haas/config.json');
  });

  await check('GLB 读取失败后释放候选并保留原模型', async () => {
    await page.route('**/assets/machines/haas/haas.glb', route => route.abort('failed')); 
    const result = await page.evaluate(() => studio.switchMachineModel('haas-mill', { notify: false }));
    assert.equal(result.changed, false, JSON.stringify(result));
    assert.ok(result.error);
    assert.equal(await page.evaluate(() => studio.scene.modelId), 'mill-original');
    assert.equal(await page.evaluate(() => studio.state.modelLoading), false);
    await page.unroute('**/assets/machines/haas/haas.glb');
  });

  await check('切换成功但本地存储失败时保留切换结果并明确提示', async () => {
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'bo-cnc-studio-settings-v2') throw new Error('quota test');
        return original.call(this, key, value);
      };
    });
    const result = await page.evaluate(() => studio.switchMachineModel('haas-mill', { notify: false }));
    assert.equal(result.changed, true, JSON.stringify(result));
    assert.equal(result.persisted, false, JSON.stringify(result));
    assert.equal(await page.evaluate(() => studio.scene.modelId), 'haas-mill');
    assert.match(await page.evaluate(() => studio.state.modelError), /未能保存/);
  });

  const report = { date: new Date().toISOString(), executor: 'Codex', url, results, errors, pass: !errors.length && results.every(result => result.pass) };
  fs.writeFileSync(path.join(root, '.codex', 'model-resource-failure-report.json'), JSON.stringify(report, null, 2), 'utf8');
  await browser.close();
  console.log(`RESULT ${results.filter(result => result.pass).length}/${results.length}; errors=${errors.length}; exit=${report.pass ? 0 : 1}`);
  process.exitCode = report.pass ? 0 : 1;
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
