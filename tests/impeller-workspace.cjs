// 日期：2026-11-19；执行者：Codex。同名目录、会话导出、配额恢复和T字格式。
const {chromium}=require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {referenceAxes}=require('./operate-actions.cjs');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
 const proof={errors:[],directory:[],toolSyntax:[]};
 try {
  const page=await browser.newPage({viewport:{width:1450,height:950}});page.setDefaultTimeout(60000);
  page.on('pageerror',e=>proof.errors.push(e.message));
  await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8799/');
  await page.waitForFunction(()=>window.studio?.state.loaded);
  await page.selectOption('#system','five-axis');await page.waitForFunction(()=>studio.state.system==='five-axis' && studio.state.loaded);
  await page.evaluate(()=>{studio.scene.renderer.shadowMap.enabled=false;studio.scene.renderer.setPixelRatio(.6);});
  const choose=async(name)=>{
   await page.locator('[data-page=cnc]').click();await page.locator('#operate-menu-select').click();
   await page.locator('[data-operate-area=manager]').click();await page.locator(`[data-program-name="${name}"]`).click();
   await page.locator('[data-operate-action=execute]').click();
   assert.equal(await page.evaluate(()=>studio.state.text===window.__workspaceExpected),true);
   await page.locator('#close-drawer').click();
  };
  for(const [number,large] of [[1,false],[2,true],[3,false]]) {
   await page.waitForFunction(()=>!studio.modelMotionBusy());
   proof.directory.push(await page.evaluate(async({number,large})=>{
    const workspace=studio.exportWorkspace();delete workspace.checkpoint;
    workspace.program={name:'SAME_NAME.MPF',text:`%_N_SAME_NAME_MPF\nG90 G0 X${number} Z100\nM30\n`+(large ? ';会话大程序\n'.repeat(80000) : '')};
    window.__workspaceExpected=workspace.program.text;
    const result=await studio.applyWorkspace(workspace);
    return {number,large,loaded:result.loaded,issue:studio.state.issue};
   },{number,large}));
   await choose('SAME_NAME.MPF');
  }
  for(const name of ['SESSION_A.MPF','SESSION_B.MPF']) {
   await page.waitForFunction(()=>!studio.modelMotionBusy());
   await page.evaluate(async name=>{
    const workspace=studio.exportWorkspace();delete workspace.checkpoint;
    workspace.program={name,text:`%_N_${name.replace('.MPF','')}_MPF\nG90 G0 Z100\nM30\n`+';大型会话\n'.repeat(100000)};
    await studio.applyWorkspace(workspace);
   },name);
  }
  proof.export=await page.evaluate(()=>{
   const w=studio.exportWorkspace();
   return {name:w.program.name,currentBytes:w.program.text.length,otherBytes:w.controller.operatePrograms['SESSION_A.MPF']?.length,
    duplicated:Object.hasOwn(w.controller.operatePrograms,'SESSION_B.MPF')};
  });
  assert.ok(proof.export.otherBytes>500000);assert.equal(proof.export.duplicated,false);
  await page.waitForFunction(()=>!studio.modelMotionBusy());
  proof.quota=await page.evaluate(async()=>{
   const workspace=studio.exportWorkspace();delete workspace.checkpoint;
   workspace.program={name:'QUOTA.MPF',text:'%_N_QUOTA_MPF\nG0 Z100\nM30\n'};
   const setItem=Storage.prototype.setItem;
   Storage.prototype.setItem=function(){throw new DOMException('本地测试配额已满','QuotaExceededError');};
   try {const result=await studio.applyWorkspace(workspace);return {...result,name:studio.state.name,issue:studio.state.issue};}
   finally {Storage.prototype.setItem=setItem;}
  });
  assert.equal(proof.quota.loaded,true);assert.equal(proof.quota.persisted,false);assert.equal(proof.quota.issue,null);
  await page.waitForFunction(()=>!studio.modelMotionBusy());
  await page.evaluate(async()=>{
   const w=await fetch('./demo/DMU75_IMPELLER_SEMI_SIM.bo-cnc.json').then(r=>r.json());
   w.program.text='%_N_DMU75_IMPELLER_SEMI_SIM_MPF\nT8\nM6\nM30\n';await studio.applyWorkspace(w);
  });
  await page.locator('[data-page=cnc]').click();
  for(const id of ['cnc-power','cnc-cycle-reset','cnc-servo']) await page.locator('#'+id).click();
  await referenceAxes(page);await page.locator('[data-mode=AUTO]').click();
  for(const command of ['T8','N100 T8','T8 M6','T=8 ; source tool','T="T8"']) {
   await page.evaluate(command=>{
    studio.state.controllerData.tools[8].shape='flat';studio.state.controllerData.tools[8].radius=99;
    studio.applyFile('TOOL_SYNTAX.MPF','%_N_DMU75_IMPELLER_SEMI_SIM_MPF\n'+command+'\nM6\nM30\n',{keepPanel:true});
   },command);
   await page.locator('#cnc-cycle-start').click();
   const result=await page.evaluate(()=>({running:studio.state.running,alarm:studio.state.alarm,next:studio.state.operateRecovery?.next}));
   assert.equal(result.running,false);assert.match(result.alarm,/T8/);assert.match(result.next,/预成形毛坯.*G54.*刀表/);
   proof.toolSyntax.push({command,...result});await page.locator('#cnc-cycle-reset').click();
  }
  assert.deepEqual(proof.errors,[]);console.log('PASS 同名MPF普通/超大替换、会话目录完整导出、完全拒写存储仍可载入、五种T字刀表校验');
 } finally {
  fs.writeFileSync(path.join(__dirname,'../.codex/impeller-workspace-report.json'),JSON.stringify(proof,null,2));await browser.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
