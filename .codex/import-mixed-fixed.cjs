// 日期：2026-11-25；执行者：Codex。验证修正版 mixed-surface MPF 的实际页面导入。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const root = path.resolve(__dirname, '..');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';
const source = path.join(root, 'demo', 'DMU75_MIXED_SURFACE_SIM_FIXED.MPF');
const reportPath = path.join(root, '.codex', 'sinumerik-fixed-import-report.json');
const report = { date: new Date().toISOString(), executor: 'Codex', url, source, errors: [], passed: false };

(async () => {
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
    path.basename(source));
    report.result = await page.evaluate(() => ({
      name: studio.state.name,
      system: studio.state.system,
      issue: studio.state.issue,
      points: studio.state.points.length,
      rapidPoints: studio.state.points.filter(point => point.rapid).length,
      g641Points: studio.state.points.filter(point => point.modal?.pathRounding?.mode === 'G641').length,
      playDisabled: document.querySelector('#play').disabled,
    }));
    assert.equal(report.result.issue, null, JSON.stringify(report.result));
    assert.ok(report.result.rapidPoints > 10, '修正版应包含显式 G0 过渡点');
    assert.ok(report.result.g641Points > 0, '修正版应保留 G641 模态');
    assert.equal(report.result.playDisabled, false);
    assert.deepEqual(report.errors, []);
    report.passed = true;
    console.log(`PASS 实际导入 ${report.result.name}：${report.result.points} 点、${report.result.rapidPoints} 个快移点、浏览器错误 0`);
  } catch (error) {
    report.failure = error.stack || error.message;
    console.error(report.failure);
    process.exitCode = 1;
  } finally {
    await browser.close();
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
