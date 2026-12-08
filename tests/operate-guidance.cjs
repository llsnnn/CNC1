// 日期：2026-11-19；执行者：Codex。通过面板按键验证受阻提示、后续步骤和恢复执行。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { referenceAxes } = require('./operate-actions.cjs');

(async () => {
  const browser = await chromium.launch({channel:'msedge', headless:true, args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  try {
    const page = await browser.newPage({viewport:{width:1500,height:950}});
    const errors = [], checkpoints = {};
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8772/');
    await page.waitForFunction(() => window.studio?.state.loaded);
    await page.selectOption('#system','five-axis');
    await page.waitForFunction(() => studio.state.system === 'five-axis' && studio.state.loaded);
    await page.locator('[data-page=cnc]').click();
    const panel = page.locator('.operate-console');
    const hint = panel.locator('[data-operate-guidance]');
    const click = selector => panel.locator(selector).click();
    const start = '#cnc-cycle-start', reset = '#cnc-cycle-reset';
    const mda = panel.locator('#cnc-mdi-input');
    const snapshot = () => page.evaluate(() => ({ mode:studio.state.controlMode, running:studio.state.running,
      program:studio.state.name, point:[...studio.scene.currentPoint], references:[...studio.state.referenced] }));
    async function expectHint(label, regex) {
      await hint.waitFor({state:'visible'});
      const text = await hint.innerText();
      assert.match(text, regex);
      checkpoints[label] = text;
    }
    async function denied(selector, label, regex) {
      const control = panel.locator(selector);
      const before = await snapshot();
      assert.equal(await control.getAttribute('aria-disabled'),'true');
      assert.match(await control.getAttribute('title'), regex);
      await control.press('Enter');
      await expectHint(label, regex);
      assert.deepEqual(await snapshot(),before);
    }
    await denied(start,'power-off',/接通机床电源/);
    await panel.locator('#cnc-servo').click({force:true});
    await expectHint('blocked-pointer',/接通机床电源/);
    await page.screenshot({path:path.join(__dirname,'../screenshots/operate-next-action.png')});
    await click('#cnc-power');
    await expectHint('reset-required',/按 RESET/);
    await click('#cnc-estop');
    await denied(start,'emergency-stop',/释放急停/);
    await click('#cnc-estop');
    await expectHint('emergency-released',/按 RESET/);
    assert.equal(await page.evaluate(()=>studio.state.servoReady),false,'释放急停不得自动使能伺服');
    assert.equal(await page.evaluate(()=>studio.state.running),false,'释放急停不得恢复循环');
    await click('#cnc-power');
    await click('#cnc-estop');
    await click('#cnc-estop');
    assert.equal(await page.evaluate(()=>studio.state.machinePower),false,'释放急停不得隐式接通机床电源');
    await click(reset);
    assert.equal(await page.evaluate(()=>studio.state.machinePower),false,'RESET 不替代机床上电');
    await denied(start,'power-still-off',/接通机床电源/);
    await click('#cnc-power');
    await click(reset);
    await expectHint('power-on-reset',/使能轴伺服/);
    await click('#cnc-servo');
    await expectHint('reference-missing',/X、Y、Z、A、C/);
    await referenceAxes(page, ['X']);
    await expectHint('remaining-axes',/Y、Z、A、C/);
    await denied('[data-axis-direction=minus]','reference-direction',/按“\+”/);
    await referenceAxes(page, ['Y','Z','A','C']);
    await denied(start,'wrong-mode',/AUTO.*MDA/);
    await click('[data-mode=MDI]');
    await click('#door-toggle');
    await denied(start,'door-open',/关闭舱门/);
    await click('#door-toggle');
    await denied(start,'mda-empty',/MDA 输入为空/);
    await mda.fill('G999');
    await click(start);
    await expectHint('mda-compile',/修正报警所指的程序段/);
    assert.equal((await snapshot()).running,false);
    await mda.fill('G91 G1 X8 F60\nG90');
    await click(start);
    await page.waitForFunction(() => studio.state.running && studio.scene.currentPoint[0] > 0.1);
    await click('#cnc-cycle-pause');
    await denied('[data-mode=AUTO]','mode-held',/CYCLE START.*RESET/);
    await denied('[data-operate-action=mdaClear]','mda-held',/CYCLE START.*RESET/);
    assert.notEqual(await mda.inputValue(),'');
    await click('[data-op-area=parameter]');
    await expectHint('parameters-held',/CYCLE START.*RESET/);
    await click('[data-offset-page=work]');
    const field = panel.locator('[data-work-offset]').first();
    assert.equal(await field.evaluate(el => el.readOnly),true);
    await click('[data-op-area=program]');
    assert.equal(await panel.locator('#operate-editor-text').evaluate(el => el.readOnly),true);
    await denied('#operate-editor-save','current-program-held',/CYCLE START.*RESET/);
    await click('[data-op-area=manager]');
    await denied('[data-operate-action=execute]','program-selection-held',/CYCLE START.*RESET/);
    await click('#operate-machine');
    await click(start);
    await page.waitForFunction(() => !studio.state.running && !studio.state.mdiReturn && Math.abs(studio.scene.currentPoint[0] - 8) < 1e-6,null,{timeout:60000});
    await click('[data-op-area=parameter]');
    assert.equal(await field.evaluate(el => el.readOnly),false);
    await click('[data-op-area=program]');
    assert.equal(await panel.locator('#operate-editor-text').evaluate(el => el.readOnly),false);
    await denied('#operate-editor-save','save-unchanged',/没有改动/);
    await click('[data-op-area=manager]');
    await click('[data-operate-action=execute]');
    assert.equal((await snapshot()).mode,'AUTO');
    assert.equal((await snapshot()).running,false);
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(__dirname,'../.codex/prompt-chain-report.json'),JSON.stringify({
      date:new Date().toISOString(), executor:'Codex', pass:true, checkpoints, final:await snapshot(), errors
    },null,2),'utf8');
    console.log(`PASS ${Object.keys(checkpoints).length} 项提示；验证受阻无动作和 MDA 续跑、编辑解锁、选择主程序。页面异常 0。`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
