// 日期：2026-11-19；执行者：Codex。分阶段入口、刀具表单与参数修正提示。
const {chromium}=require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {referenceAxes}=require('./operate-actions.cjs');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
 const proof={errors:[],stages:[]};
 try {
  const page=await browser.newPage({viewport:{width:1500,height:960}});
  page.setDefaultTimeout(120000);page.on('pageerror',e=>proof.errors.push(e.message));
  await page.route('**/api/voxel-gpu',route=>route.fulfill({json:{available:false,reason:'本用例固定验证 CPU 路径'}}));
  await page.addInitScript(() => localStorage.setItem('bo-cnc-studio-settings-v2', JSON.stringify({
   stock:[120,100,30],stockShape:'box',sweepOnly:false,voxelMode:'sparse',voxelResolutionMm:1,
   voxelChunkSize:16,voxelMaxUpdates:40000,turnStock:[80,160],tool:1,material:'铝合金',shadows:true,
  })));
  await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8799/');
  await page.waitForFunction(()=>window.studio?.state.loaded,undefined,{polling:100});
  const upgraded=await page.evaluate(()=>studio.exportWorkspace().settings);
  assert.equal(upgraded.voxelResolutionMm,.5);assert.equal(upgraded.voxelChunkSize,32);
  assert.deepEqual(upgraded.stock,[120,100,30]);assert.equal(upgraded.material,'铝合金');
  await page.evaluate(()=>{studio.scene.renderer.shadowMap.enabled=false;studio.scene.renderer.setPixelRatio(.75);});
  for(const phase of ['ROUGH','SEMI','FINISH']) {
   await page.evaluate(async phase=>{
    const response=await fetch(`./demo/DMU75_IMPELLER_${phase}_SIM.bo-cnc.json`);
    if(!response.ok) throw new Error(`叶轮工作区读取失败：${response.status}`);
    const result=await studio.applyWorkspace(await response.json());
    if(!result?.loaded) throw new Error('叶轮工作区未载入');
   },phase);
   await page.waitForFunction(phase=>studio.state.loaded && studio.state.name===`DMU75_IMPELLER_${phase}_SIM.MPF` && !studio.state.modelLoading,phase);
   const row=await page.evaluate(()=>({name:studio.state.name,issue:studio.state.issue,points:studio.state.points.length,
    guides:studio.scene.validateModelMotion(studio.state.points),shape:studio.scene.stockShape,
    removal:studio.scene.inspectMaterialRemoval(),settings:studio.exportWorkspace().settings}));
   assert.equal(row.issue,null);assert.equal(row.guides,null);assert.equal(row.shape,'impeller-preform');
   assert.equal(row.removal.sweepOnly,false);assert.equal(row.removal.voxelResolutionMm,1);
   assert.equal(row.settings.voxelMode,'sparse');assert.equal(row.settings.voxelMaxUpdates,40000);
   proof.stages.push(row);
   console.log('PASS 阶段入口',phase,row.points);
   if (phase==='ROUGH') {
    proof.firstCut=await page.evaluate(async()=>{
     const {scene,state}=studio;
     const scale=scene.world([1,0,0]).x;
     const firstCut=state.points.findIndex((point,index)=>{
      if (!index || point.rapid || point.noCut || point.spindle===0) return false;
      const tip=scene.stockPathPoint(state.points[index-1],point,1);
      return scene.voxelStock.isSolidAt([tip.x/scale,-tip.z/scale,(tip.y-scene.workOrigin.y)/scale]);
     });
     if (firstCut<1) throw new Error('未找到粗加工工作区内的首个切入段');
     const started=performance.now();
     const progress=(firstCut+4)/(state.points.length-1);
     let stats;
     do {
      stats=scene.updateMaterialRemoval(state.points,progress);
      if (!stats.pendingSegments && !stats.meshPending) break;
      await new Promise(resolve=>requestAnimationFrame(resolve));
     } while (performance.now()-started < 10000);
     assertReady(stats);
     function assertReady(result) {
      if (result.pendingSegments || result.meshPending) throw new Error('叶轮首段去料未追平');
     }
     return {firstCut,elapsedMs:performance.now()-started,stats};
    });
    assert.ok(proof.firstCut.stats.removedVoxels>0);
    assert.ok(proof.firstCut.stats.removedVolumeMm3>0);
    console.log('PASS 叶轮源刀路实际去料',proof.firstCut.stats.removedVolumeMm3,'mm³');
   }
  }
  await page.locator('[data-open=workpiece]').click();
  assert.equal(await page.locator('#voxel-display-smooth').isChecked(),true);
  assert.equal(await page.evaluate(()=>studio.scene.voxelStock.smoothNormals),true);
  await page.locator('#voxel-display-smooth').uncheck();
  await page.locator('#stock-form button[type=submit]').click();
  assert.equal(await page.evaluate(()=>studio.scene.voxelStock.smoothNormals),false);
  await page.locator('[data-open=workpiece]').click();
  assert.equal(await page.locator('#voxel-display-smooth').isChecked(),false);
  await page.locator('#voxel-display-smooth').check();
  await page.locator('#stock-form button[type=submit]').click();
  assert.equal(await page.evaluate(()=>studio.scene.voxelStock.smoothNormals),true);
  await page.locator('[data-open=workpiece]').click();
  assert.equal(await page.locator('#stock-simulation').inputValue(),'cut');
  assert.equal(await page.locator('#voxel-resolution').inputValue(),'1');
  await page.selectOption('#stock-simulation','sweep');
  assert.equal(await page.locator('#voxel-resolution').isVisible(),false);
  await page.locator('#stock-form button[type=submit]').click();
  assert.equal(await page.evaluate(()=>studio.scene.inspectMaterialRemoval().sweepOnly),true);
  await page.locator('[data-open=workpiece]').click();
  await page.selectOption('#stock-simulation','cut');
  assert.equal(await page.locator('#voxel-resolution').isVisible(),true);
  await page.locator('#voxel-resolution').fill('1.25');
  await page.locator('#stock-form button[type=submit]').click();
  assert.equal(await page.evaluate(()=>studio.scene.inspectMaterialRemoval().voxelResolutionMm),1.25);
  await page.locator('[data-page=tools]').click();await page.selectOption('#library-tool','8');
  assert.equal(await page.locator('#library-form [name=shape]').inputValue(),'taper-ball');
  assert.equal(await page.locator('#library-form [name=ballRadius]').inputValue(),'4');
  await page.locator('#library-form').getByText('保存刀具参数',{exact:true}).click();
  assert.equal(await page.evaluate(()=>studio.state.controllerData.tools[8].shape),'taper-ball');
  await page.selectOption('#library-tool','7');
  assert.equal(await page.locator('#library-form [name=shape]').inputValue(),'bull');
  assert.equal(await page.locator('#library-form [name=cornerRadius]').inputValue(),'2');
  await page.locator('#library-form').getByText('保存刀具参数',{exact:true}).click();
  await page.locator('#close-drawer').click();
  await page.locator('[data-page=cnc]').click();
  for(const id of ['cnc-power','cnc-cycle-reset','cnc-servo']) await page.locator('#'+id).click();
  await referenceAxes(page);await page.locator('[data-mode=AUTO]').click();
  await page.evaluate(()=>{studio.state.controllerData.workOffsets[54]=[1,0,0];});
  await page.locator('#cnc-cycle-start').click();
  proof.blocked=await page.evaluate(()=>({running:studio.state.running,recovery:studio.state.operateRecovery}));
  assert.equal(proof.blocked.running,false);assert.match(proof.blocked.recovery.next,/预成形毛坯.*G54.*刀表/);
  await page.evaluate(()=>{studio.state.controllerData.workOffsets[54]=[0,0,0];});
  await page.locator('#cnc-cycle-reset').click();
  proof.cancelled=await page.evaluate(()=>{
   document.querySelector('#cnc-cycle-start').click();
   const preparing=studio.state.preparing;
   document.querySelector('#cnc-cycle-pause').click();
   return {preparing, cancelled:!studio.state.preparing && !studio.state.running};
  });
  assert.deepEqual(proof.cancelled,{preparing:true,cancelled:true});
  await page.locator('#cnc-cycle-reset').click();await page.locator('#cnc-cycle-start').click();
  await page.waitForFunction(()=>studio.state.running || studio.state.alarm);
  assert.equal(await page.evaluate(()=>studio.state.running),true);
  await page.locator('#cnc-cycle-pause').click();await page.locator('#cnc-cycle-reset').click();
  await page.locator('#close-drawer').click();
  // 在真实转换轨迹中选择一个非零 A/C 点，隐藏密集刀轨和外罩以观察刀具与转台。
  proof.pose=await page.evaluate(()=>{
   const {scene,state}=studio;
   const p=state.points.find(p=>!p.rapid && p.rotary && Math.abs(p.rotary.A)>45 && Math.abs(p.rotary.C)>30 && p.p[2]<100);
   state.manual=true;state.manualPosition=[...p.p];state.manualRotary={...p.rotary};state.modal.tool=p.tool;
   scene.makeTool(p.tool,state.controllerData.tools[p.tool]);scene.setPosition(p.p,p.rotary);
   scene.path.visible=false;scene.setMachineMode('hidden');scene.focusTool();scene.zoom(.9);scene.invalidate();
   return {p:p.p,rotary:p.rotary,tool:p.tool,mountGap:scene.inspectModel().mountGap};
  });
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.screenshot({path:path.join(root,'screenshots/impeller-five-axis-pose.png')});
  assert.ok(proof.pose.mountGap<.001);assert.deepEqual(proof.errors,[]);
  await page.locator('[data-open=workpiece]').click();
  await page.locator('#voxel-resolution').fill('0.5');
  await page.locator('#stock-form button[type=submit]').click();
  await page.waitForFunction(()=>studio.scene.voxelBaselineReady,undefined,{timeout:120000});
  await page.evaluate(()=>{
   const {scene}=studio;
   scene.machine.visible=false;scene.shell.visible=false;scene.path.visible=false;scene.stock.visible=true;
   scene.stock.updateMatrixWorld(true);
   const target=scene.stock.getWorldPosition(scene.stockCenter.clone());
   scene.controls.target.copy(target);
   scene.camera.position.set(target.x+570,target.y+420,target.z+720);
   scene.controls.update();scene.camera.updateMatrixWorld(true);scene.invalidate();
  });
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.screenshot({path:path.join(root,'screenshots/impeller-voxel-stock-05mm.png')});
  console.log('PASS 三阶段入口、圆角/锥球刀编辑、G54提示及修正后可启动、实际轨迹姿态截图');
 } finally {
  fs.writeFileSync(path.join(root,'.codex/impeller-interface-report.json'),JSON.stringify(proof,null,2));await browser.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
