// 日期：2026-11-25；执行者：Codex。验证刀具管理的新增刀沿行在窄屏不溢出。
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    for (const viewport of [{ width: 696, height: 1176 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
      await page.goto(url);
      await page.waitForFunction(() => window.studio?.state.loaded);
      await page.locator('[data-page=tools]').click();
      const result = await page.evaluate(() => {
        const row = document.querySelector('.tool-edge-create-row');
        const label = row.querySelector('.field');
        const input = row.querySelector('#library-new-edge');
        const button = row.querySelector('#library-add-edge');
        const rect = element => {
          const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
          return { left, right, top, bottom, width, height };
        };
        const labelStyle = getComputedStyle(label);
        return { label: rect(label), input: rect(input), button: rect(button),
          labelWritingMode: labelStyle.writingMode, labelWidth: label.clientWidth,
          textLineHeight: parseFloat(getComputedStyle(label).lineHeight) || 20 };
      });
      assert.equal(result.labelWritingMode, 'horizontal-tb');
      assert.ok(result.label.width > 150, `标签列过窄：${JSON.stringify(result)}`);
      assert.ok(result.label.right <= result.button.left + 1, `输入标签与按钮重叠：${JSON.stringify(result)}`);
      assert.ok(result.input.right <= result.button.left + 1, `输入框与按钮重叠：${JSON.stringify(result)}`);
      assert.ok(result.label.height < 100, `标签异常换行：${JSON.stringify(result)}`);
      console.log(`PASS ${viewport.width}px：标签/输入框与按钮分离，${JSON.stringify(result)}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
