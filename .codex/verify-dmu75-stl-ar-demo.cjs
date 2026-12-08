// 日期：2026-11-23；执行者：Codex。由项目页启动，在 840D 面板完成加工。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const {referenceAxes} = require('../tests/operate-actions.cjs');
const base = 'DMU75_STL_AR_DEMO', url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';
(async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  const report = {date:new Date().toISOString(),url,errors:[],pass:false};
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    page.on('pageerror',e => report.errors.push(e.message));
    await page.goto(url); await page.waitForFunction(() => window.studio?.state.loaded);
    await page.locator('[data-page=project]').click();
    report.entry = await page.locator('#project-stl-arc').innerText();
    await page.locator('#project-stl-arc').click();
    await page.waitForFunction(name => studio.state.name === name && studio.scene.voxelBaselineReady, base + '.MPF');
    report.points = { arc: [0,-3.5,-1], chord: [0,-8,-1], notch: [3,3,-1], floor: [0,-3.5,-3], leftArm: [-6,6,-1] };
    const solid = () => page.evaluate(probes => Object.fromEntries(Object.entries(probes).map(([key,p]) => [key,studio.scene.voxelStock.isSolidAt(p)])),report.points);
    report.before = await solid();
    assert.deepEqual(report.before,{arc:true,chord:true,notch:false,floor:true,leftArm:true});
    report.model = await page.evaluate(() => ({id:studio.scene.modelId,dimensions:studio.scene.stockDimensions,shape:studio.scene.voxelStock.shape,resolution:studio.scene.voxelStock.resolution,material:studio.scene.voxelStock.stats().materialVoxels,tool:studio.state.controllerData.tools[1]}));
    const beforeText = await page.evaluate(() => studio.state.text);
    assert.equal(beforeText.trim(),fs.readFileSync(path.join(__dirname,'../demo',base + '.MPF'),'utf8').trim());
    await page.locator('[data-page=cnc]').click();
    for(const id of ['cnc-power','cnc-cycle-reset','cnc-servo']) await page.locator('#'+id).click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click(); await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => studio.state.alarm || !studio.state.running && studio.state.progress >= .999999, null, {timeout:60000});
    report.end=await page.evaluate(() => ({progress:studio.state.progress,alarm:studio.state.alarm,issue:studio.state.issue,
      lastBlock:studio.state.blocks.at(-1),removal:studio.scene.inspectMaterialRemoval(),shape:studio.scene.voxelStock.shape}));
    assert.equal(report.end.progress,1); assert.equal(report.end.alarm,''); assert.equal(report.end.issue,null);
    assert.ok(report.end.removal.removedVoxels>0); assert.equal(report.end.shape,'custom-mesh');
    assert.match(JSON.stringify(report.end.lastBlock),/M30/i);
    report.after = await solid();
    assert.deepEqual(report.after,{arc:false,chord:true,notch:false,floor:true,leftArm:true});
    await page.screenshot({path:path.join(__dirname,base+'-panel.png')});
    await page.evaluate(async () => {
      const {Vector3} = await import('three'), s=studio.scene;
      s.flushMaterialDisplay();
      s.path.visible=false; s.tool.visible=false; s.grid.visible=false; s.axesHelper.visible=false;
      s.machine.traverse(o => {if(o.isMesh && !s.stock.getObjectById(o.id)) o.visible=false;});
      s.controllerToolFocus=false; s.camera.clearViewOffset(); s.controls.minDistance=1;
      const target=s.stock.localToWorld(new Vector3(0,s.workOrigin.y-6,0));
      s.camera.aspect=s.renderer.domElement.width/s.renderer.domElement.height;
      s.controls.target.copy(target); s.camera.position.copy(target).add(new Vector3(45,105,71));
      s.controls.enableDamping=false; s.controls.update(); s.camera.updateProjectionMatrix(); s.render();
    });
    // 直接读取当前可见 WebGL 画布，保留实际渲染像素。
    const png = await page.evaluate(() => {studio.scene.render();return studio.scene.renderer.domElement.toDataURL('image/png').split(',')[1];});
    fs.writeFileSync(path.join(__dirname,base+'-stock.png'),Buffer.from(png,'base64'));
    report.screenshots = ['panel', 'stock'].map(view => {
      const file = base + '-' + view + '.png';
      const data = fs.readFileSync(path.join(__dirname,file));
      assert.equal(data.subarray(0,8).toString('hex'), '89504e470d0a1a0a');
      return {file, width:data.readUInt32BE(16), height:data.readUInt32BE(20)};
    });
    assert.deepEqual(report.errors,[]); report.pass=true;
    console.log(JSON.stringify({pass:true,removedVoxels:report.end.removal.removedVoxels,after:report.after}));
  } catch (e) { report.failure=e.stack; throw e; }
  finally { fs.writeFileSync(path.join(__dirname,base+'-browser.json'),JSON.stringify(report,null,2),'utf8'); await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
