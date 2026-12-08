// 日期：2026-11-25；执行者：Codex。验证项目菜单只保留通用工作区入口。
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';
const removedText = [
  'STEP-NC', '请从此处重新打开', 'DMU75', 'R50 球面空运行', 'R50 球面精加工',
  '圆弧 / 宏 / 刀补示教', '圆弧 / 几何补偿示教', 'L 形毛坯圆弧加工',
];

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    await page.locator('[data-page=project]').click();
    const drawer = page.locator('#drawer');
    await assert.doesNotReject(() => drawer.waitFor({ state: 'visible' }));
    const text = await drawer.textContent();
    for (const phrase of removedText) assert.equal(text.includes(phrase), false, `项目菜单仍包含：${phrase}`);
    for (const selector of ['#project-import', '#project-export', '#project-subprogram', '#sample-mill', '#sample-mill-cut', '#sample-turn']) {
      assert.equal(await drawer.locator(selector).count(), 1, `项目菜单缺少保留入口：${selector}`);
    }
    assert.equal(await drawer.locator('[data-impeller-workspace]').count(), 0);
    assert.equal(await drawer.locator('[data-teaching-program]').count(), 0);
    assert.equal(await drawer.locator('#project-stl-arc').count(), 0);
    assert.deepEqual(errors, []);
    console.log(`PASS 项目菜单清理：保留入口 6 个，删除入口 0 个，页面错误 0`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
