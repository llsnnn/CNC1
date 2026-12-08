// 日期：2026-11-25；执行者：Codex。验证 G641 ADIS 示例可在实际页面导入。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const root = path.resolve(__dirname, '..');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';
const source = path.join(root, 'demo', 'DMU75_MIXED_SURFACE_SIM.MPF');
const reportPath = path.join(root, '.codex', 'sinumerik-adis-import-report.json');

(async () => {
  const report = { date: new Date().toISOString(), executor: 'Codex', url, source, errors: [], passed: false };
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(90000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    page.on('response', response => { if (response.status() >= 400) report.errors.push(`${response.status()} ${response.url()}`); });
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    await page.locator('#file-input').setInputFiles(source);
    await page.waitForFunction(name => studio.state.loaded && studio.state.name === name &&
      studio.state.system === 'five-axis' && studio.state.points.length > 36000,
    path.basename(source), { timeout: 90000 });
    report.result = await page.evaluate(() => ({
      name: studio.state.name,
      system: studio.state.system,
      issue: studio.state.issue,
      points: studio.state.points.length,
      g641Points: studio.state.points.filter(point => point.modal?.pathRounding?.mode === 'G641').length,
      playDisabled: document.querySelector('#play').disabled,
      runState: document.querySelector('#run-state-text')?.textContent || '',
    }));
    assert.equal(report.result.issue, null, JSON.stringify(report.result));
    assert.ok(report.result.g641Points > 0, '页面轨迹应保留 G641 模态');
    assert.equal(report.result.playDisabled, false, '有效预览应允许开始回放');
    assert.deepEqual(report.errors, []);
    report.passed = true;
    console.log(`PASS 实际导入 ${report.result.name}：${report.result.points} 点，issue=null，回放已启用，浏览器错误 0`);
  } catch (error) {
    report.failure = error.stack || error.message;
    console.error(report.failure);
    process.exitCode = 1;
  } finally {
    await browser.close();
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
