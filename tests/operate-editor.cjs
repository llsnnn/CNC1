// 日期：2026-11-19；执行者：Codex。验证 Operate 程序编辑与参数区边界。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8766/');
    await page.waitForFunction(() => window.studio?.state.loaded, null, { timeout: 120000 });
    await page.selectOption('#system', 'five-axis');
    await page.waitForFunction(() => studio.state.system === 'five-axis' && studio.state.loaded, null, { timeout: 120000 });
    await page.locator('[data-page=cnc]').click();
    const panel = page.locator('.sinumerik-console');
    await page.keyboard.press('F10');
    await panel.locator('[data-op-area=manager], [data-operate-area=manager]').first().click();
    const program = panel.locator('[data-program-name]').first();
    assert.equal(await program.count(), 1, '程序管理器至少应显示一个 MPF');
    const name = await program.getAttribute('data-program-name');
    await program.click();
    await panel.locator('[data-operate-action=edit]').click();
    const editor = panel.locator('#operate-editor-text');
    assert.equal(await editor.count(), 1);
    const original = await editor.inputValue();
    await editor.focus();
    await panel.locator('[data-nc-key=END]').click();
    await panel.locator('[data-nc-key=INPUT]').click();
    await panel.locator('[data-nc-key=G]').click();
    assert.notEqual(await editor.inputValue(),original,'NC 键盘接入主程序编辑稿');
    await editor.fill(original + '\\n; EDITOR REGRESSION');
    await panel.locator('#operate-editor-save').click();
    await page.waitForFunction(n => studio.state.name === n, name);
    await panel.locator('#operate-machine').click();
    assert.equal(await panel.getAttribute('data-operate-area-current'), 'machine');
    await panel.locator('#operate-menu-select').click();
    await panel.locator('[data-op-area=parameter], [data-operate-area=parameter]').first().click();
    assert.equal(await panel.getAttribute('data-operate-area-current'), 'parameter');
    assert.equal(await panel.locator('[data-operate-parameters]').count(), 1);
    await panel.locator('#operate-machine').click();
    assert.equal(await panel.locator('#cnc-mdi-input').count(), 0, 'AUTO 页面不应伪造 MDA 输入');
    const layouts=[];
    for(const width of [1500,460,390]) {
      await page.setViewportSize({width,height:width===1500?1200:840});
      await page.locator('#drawer-body').evaluate(el=>{el.scrollTop=0;});
      const layout=await panel.evaluate(el=>{
        const rect=el.getBoundingClientRect(),drawer=el.closest('dialog');
        return {viewport:innerWidth,panelWidth:rect.width,scrollWidth:el.scrollWidth,drawerLeft:drawer.getBoundingClientRect().left,drawerRight:drawer.getBoundingClientRect().right};
      });
      assert.ok(layout.scrollWidth<=layout.panelWidth+1,`操作面板在 ${width}px 不得横向溢出：${JSON.stringify(layout)}`);
      for(const selector of ['#cnc-cycle-start','#cnc-estop','[data-nc-key=INPUT]','[data-override-control=spindle][type=range]']) {
        const control=panel.locator(selector);
        await control.scrollIntoViewIfNeeded();
        assert.equal(await control.isVisible(),true,`${width}px 控件滚动可达：${selector}`);
      }
      layouts.push(layout);
      await page.locator('#drawer-body').evaluate(el=>{el.scrollTop=0;});
      await page.screenshot({path:path.resolve(__dirname,`../screenshots/operate-layout-${width}-20261125.png`)});
    }
    assert.deepEqual(errors, []);
    const report = { name, originalLength: original.length, savedLength: original.length + '\\n; EDITOR REGRESSION'.length,layouts, errors };
    fs.writeFileSync(path.resolve(__dirname, '../.codex/operate-editor-report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
