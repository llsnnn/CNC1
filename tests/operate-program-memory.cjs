// 日期：2026-11-19；执行者：Codex。验证通道选程序、MDA 清零和本地 NC 目录的边界。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { referenceAxes } = require('./operate-actions.cjs');

(async () => {
  const browser = await chromium.launch({channel:'msedge', args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  try {
    const page = await browser.newPage({viewport:{width:1500,height:950}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const chooseMachine = async () => {
      await page.waitForFunction(() => window.studio?.state.loaded);
      await page.selectOption('#system','five-axis');
      await page.waitForFunction(() => studio.state.system === 'five-axis' && studio.state.loaded);
    };
    const inspect = () => page.evaluate(() => {
      const scene = studio.scene, stock = scene.inspectMaterialRemoval();
      return { p:[...scene.currentPoint], r:{...scene.currentRotary}, tool:scene.mountedTool,
        removedVoxels:stock.removedVoxels, removedVolumeMm3:stock.removedVolumeMm3,
        displayedRemovedVoxels:stock.displayedRemovedVoxels, materialVoxels:stock.materialVoxels };
    });
    const click = selector => page.locator(selector).click();
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8772/');
    await chooseMachine();
    await click('[data-page=cnc]');
    await click('#cnc-power'); await click('#cnc-cycle-reset'); await click('#cnc-servo');
    await referenceAxes(page);
    await click('[data-mode=MDI]');
    const command = 'G90 G54 G0 X0 Y0 Z3\nS900 M3\nG1 Z-2 F600\nX6\nM5';
    await page.locator('#cnc-mdi-input').fill(command);
    await page.waitForFunction(()=>studio.scene.voxelBaselineReady,null,{timeout:60000});
    await click('#cnc-cycle-start');
    await page.waitForFunction(() => {
      const stock=studio.scene.inspectMaterialRemoval();
      return !studio.state.mdiReturn && !studio.state.running && stock.removedVoxels>0
        && stock.displayedRemovedVoxels===stock.removedVoxels && !stock.meshPending && !stock.gpuPending;
    },null,{timeout:60000});
    const afterCut = await inspect();
    assert.ok(afterCut.removedVoxels > 0 && afterCut.removedVolumeMm3 > 0);
    assert.deepEqual(afterCut.p,[6,0,-2]);
    assert.equal(await page.locator('#cnc-mdi-input').inputValue(),command);
    await click('#cnc-cycle-reset');
    assert.deepEqual(await inspect(), afterCut);
    assert.equal(await page.locator('#cnc-mdi-input').inputValue(),command);
    // 由文件输入走正常导入流程，在同一原点验证选择不会产生运动或重建毛坯。
    const file = 'KEEP_STOCK.MPF', source = 'N10 G90 G0 Z12\nN20 M30';
    await page.locator('#file-input').setInputFiles({name:file,mimeType:'text/plain',buffer:Buffer.from(source)});
    await page.waitForFunction(name => studio.state.name === name, file);
    assert.deepEqual(await inspect(), afterCut);
    assert.equal(await page.evaluate(() => studio.state.running),false);
    await page.reload();
    await chooseMachine();
    assert.deepEqual(await page.evaluate(() => [studio.state.name,studio.state.text]),[file,source]);
    await click('[data-page=cnc]');
    await click('#operate-menu-select'); await click('[data-operate-area=manager]');
    assert.equal(await page.locator('[data-program-name="KEEP_STOCK.MPF"]').count(),1);
    assert.equal(await page.locator('[data-program-name="DMU75_DEMO.MPF"]').count(),1);
    assert.deepEqual(errors,[]);
    const report = {afterCut,resetAndSelect:'相同',restored:file,errors};
    fs.writeFileSync(path.join(__dirname,'../.codex/operate-program-memory.json'),JSON.stringify(report,null,2));
    console.log(JSON.stringify(report));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
