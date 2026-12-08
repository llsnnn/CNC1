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
  await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8799/');
  await page.waitForFunction(()=>window.studio?.state.loaded);
  await page.evaluate(()=>{studio.scene.renderer.shadowMap.enabled=false;studio.scene.renderer.setPixelRatio(.75);});
  for(const phase of ['ROUGH','SEMI','FINISH']) {
   await page.locator('[data-page=project]').click();
   await page.locator(`[data-impeller-workspace=${phase}]`).click();
   await page.waitForFunction(phase=>studio.state.loaded && studio.state.name===`DMU75_IMPELLER_${phase}_SIM.MPF` && !studio.state.modelLoading,phase);
   const row=await page.evaluate(()=>({name:studio.state.name,issue:studio.state.issue,points:studio.state.points.length,
    guides:studio.scene.validateModelMotion(studio.state.points),shape:studio.scene.stockShape,sweep:studio.scene.stockSweepOnly}));
   assert.equal(row.issue,null);assert.equal(row.guides,null);assert.equal(row.shape,'cylinder');assert.equal(row.sweep,true);
   proof.stages.push(row);
   console.log('PASS 阶段入口',phase,row.points);
  }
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
  assert.equal(proof.blocked.running,false);assert.match(proof.blocked.recovery.next,/STEP-NC.*工作区/);
  await page.evaluate(()=>{studio.state.controllerData.workOffsets[54]=[0,0,0];});
  await page.locator('#cnc-cycle-reset').click();await page.locator('#cnc-cycle-start').click();
  assert.equal(await page.evaluate(()=>studio.state.running),true);
  await page.locator('#cnc-cycle-pause').click();await page.locator('#cnc-cycle-reset').click();
  await page.locator('#close-drawer').click();
  // 在真实转换轨迹中选择一个非零A/C点，隐藏密集刀轨和外罩以观察圆柱、刀具与转台。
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
  console.log('PASS 三阶段入口、圆角/锥球刀编辑、G54提示及修正后可启动、实际轨迹姿态截图');
 } finally {
  fs.writeFileSync(path.join(root,'.codex/impeller-interface-report.json'),JSON.stringify(proof,null,2));await browser.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
