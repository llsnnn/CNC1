// 日期：2026-11-19；执行者：Codex。实际入口、完整联动和逐点装配校验。
const {chromium} = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {referenceAxes} = require('./operate-actions.cjs');
const root = path.resolve(__dirname, '..');

(async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  const proof = {date:new Date().toISOString(), errors:[], method:'完整程序经同一插补器加速推进；每虚拟帧250ms，进给1000倍、快速100倍，仅用于自动验收。'};
  try {
    const page = await browser.newPage({viewport:{width:1450,height:950}});
    page.setDefaultTimeout(120000);
    page.on('pageerror', e => proof.errors.push(e.message));
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8799/');
    await page.waitForFunction(() => window.studio?.state.loaded);
    await page.evaluate(() => {studio.scene.renderer.shadowMap.enabled=false; studio.scene.renderer.setPixelRatio(.65);});
    // 通过真实项目按钮加载，确认导入同时设置控制器、模型、刀表和毛坯。
    await page.locator('[data-page=project]').click();
    await page.locator('[data-impeller-workspace=FULL]').click();
    await page.waitForFunction(() => studio.state.loaded && studio.state.name==='DMU75_IMPELLER_FULL_SIM.MPF' && !studio.state.modelLoading);
    proof.loaded = await page.evaluate(() => ({system:studio.state.system, profile:studio.state.controllerProfile,
      model:studio.scene.modelId, points:studio.state.points.length, issue:studio.state.issue,
      dimensions:studio.scene.stockDimensions, stock:studio.scene.inspectMaterialRemoval(),
      material:studio.exportWorkspace().settings.material, guideIssue:studio.scene.validateModelMotion(studio.state.points),
      persistentBytes:localStorage.getItem('bo-cnc-controller-data-v1')?.length || 0,
      tools:Object.fromEntries([7,9,8,10].map(n => [n, studio.state.controllerData.tools[n]]))}));
    assert.equal(proof.loaded.issue, null);
    assert.equal(proof.loaded.guideIssue, null);
    assert.equal(proof.loaded.system, 'five-axis');
    assert.equal(proof.loaded.profile, 'sinumerik-840dsl');
    assert.equal(proof.loaded.model, 'dmg75-sinumerik-5x');
    assert.deepEqual(proof.loaded.dimensions,[160,160,92]);
    assert.equal(proof.loaded.stock.shape,'cylinder');
    assert.equal(proof.loaded.stock.sweepOnly,true);
    assert.equal(proof.loaded.material,'Ti6Al4V');
    assert.ok(proof.loaded.persistentBytes<500000);
    assert.equal(proof.loaded.tools[8].ballRadius,4);
    assert.equal(proof.loaded.tools[10].ballRadius,3);
    console.log('PASS 完整工作区入口、圆柱、材料、刀表及全部滑座支承范围');

    // 与源数据核对实际 CAD 工件逆变换，独立于 Python 的三角公式。
    const source = JSON.parse(fs.readFileSync(path.join(root,'demo/impeller-toolpaths.json'),'utf8'));
    const wanted=[];
    for (const step of source.steps.filter(s=>!s.noCut)) {
      for (const p of step.paths) {
        for (let i=0;i<p.positions.length;i++) wanted.push([p.positions[i],p.directions[i]]);
      }
    }
    const sample=[];
    for (let i=0;i<wanted.length;i+=127) sample.push({index:i, point:wanted[i][0], axis:wanted[i][1]});
    // MPF每个PATH内部的新增点由脚本报告计数。把源点依次匹配输出的工件局部TCP。
    proof.kinematics = await page.evaluate(sample => {
      const {scene,state}=studio;
      const mm=scene.world([1,0,0]).x;
      const rows=state.text.split(/\r?\n/);
      const generated=state.points.filter(p=>/^G[01] X.* Y.* Z.* A.* C/.test(rows[p.line]||''));
      let cursor=0,maxTip=0,maxAxis=0;
      for (const s of sample) {
        const expected=[s.point[0],s.point[1],s.point[2]+38.148899254016];
        let best=Infinity,bestPoint=null;
        for (;cursor<generated.length;cursor++) {
          const p=generated[cursor],v=scene.stockPathPoint(p,p,0);
          const tcp=[v.x/mm,-v.z/mm,(v.y-scene.workOrigin.y)/mm];
          const axis=p.toolAxis;
          const axisError=Math.hypot(axis[0]-s.axis[0],-axis[2]-s.axis[1],axis[1]-s.axis[2]);
          const error=Math.max(Math.hypot(...tcp.map((v,i)=>v-expected[i])),axisError*10);
          if(error<best){best=error;bestPoint=p;}
          if(error<.00001){cursor++;break;}
        }
        if(best>.00001) throw new Error('源点'+s.index+' 未匹配，误差'+best);
        maxTip=Math.max(maxTip,best);
        const axis=bestPoint.toolAxis;
        maxAxis=Math.max(maxAxis,Math.hypot(axis[0]-s.axis[0],-axis[2]-s.axis[1],axis[1]-s.axis[2]));
      }
      return {samples:sample.length,maxTipMm:maxTip,maxAxisVectorError:maxAxis};
    }, sample);
    assert.ok(proof.kinematics.maxTipMm<.00001);
    assert.ok(proof.kinematics.maxAxisVectorError<1e-6);
    console.log('PASS 源CL、刀轴与实际CAD坐标链',JSON.stringify(proof.kinematics));

    await page.locator('[data-page=cnc]').click();
    for(const id of ['cnc-power','cnc-cycle-reset','cnc-servo']) await page.locator('#'+id).click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    await page.locator('#close-drawer').click();
    await page.locator('#play').click();
    assert.equal(await page.evaluate(()=>studio.state.running || studio.state.alarm),true);
    proof.execution = await page.evaluate(() => {
      const {scene,state}=studio;
      state.speed=100000; state.rapidOverride=10000;
      let time=performance.now(),frames=0,peakRpm=0,maxMountGap=0;
      const toolOrder=[],phases=new Set(),rotary=[];
      while(state.running && frames++<30000) {
        time+=250;
        scene.onFrame(time);
        scene.animateMachine(.25);
        if(toolOrder.at(-1)!==scene.mountedTool) toolOrder.push(scene.mountedTool);
        if(scene.isToolChanging()) phases.add(scene.inspectToolChange().phase);
        if(scene.spindleRunning) peakRpm=Math.max(peakRpm,scene.spindleRpm);
        if(frames%30===0) {
          maxMountGap=Math.max(maxMountGap,scene.inspectModel().mountGap);
          rotary.push([scene.currentRotary.A,scene.currentRotary.C]);
        }
      }
      state.speed=100;state.rapidOverride=100;
      return {frames,peakRpm,maxMountGap,toolOrder,phases:[...phases],rotarySamples:rotary,
        alarm:state.alarm,progress:state.progress,running:state.running,spindle:scene.spindleRunning,
        rotary:{...scene.currentRotary},position:[...scene.currentPoint],removal:scene.inspectMaterialRemoval(),
        blockCount:state.blocks.length,pointCount:state.points.length,elapsed:state.elapsed};
    });
    assert.equal(proof.execution.progress,1);
    assert.equal(proof.execution.running,false);
    assert.equal(proof.execution.alarm,'');
    assert.equal(proof.execution.spindle,false);
    assert.ok(proof.execution.peakRpm>=4775);
    assert.ok(proof.execution.maxMountGap<.001);
    assert.ok([7,9,8,10].every(n=>proof.execution.toolOrder.includes(n)));
    assert.ok(proof.execution.phases.length>=3);
    assert.ok(proof.execution.rotarySamples.some(([a,c])=>Math.abs(a)>10 && Math.abs(c)>10));
    assert.equal(proof.execution.removal.removedVertices,0);
    assert.equal(proof.execution.rotary.A,0);
    assert.equal(proof.execution.rotary.C,0);
    console.log('PASS 完整124工步经换刀/主轴/A/C执行至M30',proof.execution.frames);
    // 加工近景与真实非零A/C姿态，截图标注为联动显示，无假生成的成品。
    await page.evaluate(() => {
      const {scene,state}=studio;
      const index=state.points.findIndex(p=>!p.rapid && Math.abs(p.rotary?.A)>45 && Math.abs(p.rotary?.C)>30);
      document.querySelector('#timeline').value=String(index/(state.points.length-1)*1000);
      document.querySelector('#timeline').dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('#dmu-spindle-view')?.click();
    });
    await page.screenshot({path:path.join(root,'screenshots/impeller-five-axis.png')});
    assert.deepEqual(proof.errors,[]);
  } finally {
    fs.writeFileSync(path.join(root,'.codex/impeller-simulation-report.json'),JSON.stringify(proof,null,2));
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
