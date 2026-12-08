// 在控制台上选轴再按方向键，逐轴核对 NC 的参考状态。
const assert = require('node:assert/strict');

async function referenceAxes(page, axes = ['X','Y','Z','A','C']) {
  await page.locator('[data-mode=JOG]').click();
  await page.locator('[data-mode=REF]').click();
  for (const axis of axes) {
    const i = 'XYZAC'.indexOf(axis);
    const before = await page.evaluate(() => [...studio.state.referenced]);
    await page.locator(`[data-select-axis="${axis}"]`).click();
    await page.locator('[data-axis-direction=plus]').click();
    await page.waitForFunction(i => !studio.state.running && studio.state.referenced[i], i);
    const after = await page.evaluate(() => [...studio.state.referenced]);
    assert.deepEqual(after, before.map((old, j) => j === i || old), '回参考点只应更新所选轴');
  }
}

module.exports = {referenceAxes};
