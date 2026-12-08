// 日期：2026-11-19；执行者：Codex。通过界面写刀表，按总装逆变换逐点复核球面程序。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { referenceAxes } = require('./operate-actions.cjs');
const root = path.resolve(__dirname,'..');

(async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  try {
    const page = await browser.newPage({viewport:{width:1450,height:900}});
    const proof = {tools:{}, spindle:{}, programs:{}, errors:[]};
    page.on('pageerror',e=>{proof.errors.push(e.message);console.error(e.message);});
    page.setDefaultTimeout(60000);
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8766/');
    const ready = async id => {
      await page.waitForFunction(id=>window.studio?.state.system===id && studio.state.loaded,id);
      await page.evaluate(()=>{
        studio.scene.renderer.shadowMap.enabled=false;
        studio.scene.renderer.setPixelRatio(.75);
        studio.scene.resize();
      });
    };
    const close = () => page.locator('#close-drawer').click();
    for (const [i,system] of ['mill','turn','five-axis'].entries()) {
      if(i) await page.selectOption('#system',system);
      await ready(system);
      await page.locator('[data-page=tools]').click();
      await page.locator('#library-tool').selectOption('12');
      const form = page.locator('#library-form');
      const name = system+' 试刀';
      await form.locator('[name=name]').fill(name);
      const field = system==='turn' ? 'geometryX' : 'physicalLength';
      await form.locator('[name='+field+']').fill('4.25');
      if (system==='mill') await form.locator('[name=length]').fill('7.75');
      if (system!=='turn') await form.locator('[name=shape]').selectOption('ball');
      await form.locator('[name=radius]').fill(String(i+1.25));
      await form.getByText('保存刀具参数',{exact:true}).click();
      assert.equal(await page.evaluate(()=>studio.scene.mountedTool),1);
      await form.locator('[data-tool="12"]').click();
      assert.equal(await page.locator('#tool-id').innerText(),'T12');
      assert.equal(await page.locator('#tool-name').innerText(),name);
      await close();
      await page.reload(); await ready('mill');
      if(i) { await page.selectOption('#system',system); await ready(system); }
      const item = await page.evaluate(()=>({tool:studio.state.controllerData.tools[12], mounted:studio.scene.mountedTool,
        shape:studio.scene.tool.getObjectByName('mill-ball-tip')?.name || null, modal:studio.state.modal.tool}));
      assert.equal(item.tool.name,name); assert.equal(item.tool[field],4.25); assert.equal(item.tool.radius,i+1.25);
      if(system==='mill') assert.equal(item.tool.length,7.75);
      assert.equal(item.mounted,12); assert.equal(item.modal,12);
      if(system!=='turn') assert.ok(item.shape);
      proof.tools[system]=item;
      console.log('PASS 刀表',system);
    }
    await page.locator('#dmu-spindle-view').click();
    for(const id of ['cnc-power','cnc-cycle-reset','cnc-servo']) await page.locator('#'+id).click();
    await page.locator('.operate-aux summary').click();
    const phase = () => page.evaluate(()=>({angle:studio.scene.axes.rotor.rotation.y, tool:studio.scene.tool.rotation.y,
      housing:studio.scene.axes.spindle.rotation.y, rpm:studio.scene.spindleRpm, marker:!!studio.scene.tool.getObjectByName('holder-phase-mark')}));
    for (const direction of ['forward','reverse']) {
      if(direction==='reverse') await page.locator('#cnc-spindle-direction').click();
      const first = await phase();
      await page.locator('#cnc-spindle').click();
      await page.waitForFunction(a=>Math.abs(studio.scene.axes.rotor.rotation.y-a)>.1,first.angle);
      const mid = await phase();
      assert.ok(mid.rpm>0 && mid.marker && mid.housing===first.housing && Math.abs(mid.angle-mid.tool)<1e-10);
      assert.equal(Math.sign(mid.angle-first.angle),direction==='forward'?-1:1);
      await page.locator('#cnc-spindle').click();
      const stopped = await phase();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.equal((await phase()).angle,stopped.angle);
      proof.spindle[direction]={first,mid,stopped};
    }
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    await close();
    for(const variant of ['AIR','FIN']) {
      const file='DMU75_R50_'+variant+'_SIM.MPF';
      await page.locator('[data-page=project]').click();
      await page.locator('[data-teaching-program="'+file+'"]').click();
      await page.waitForFunction(name=>studio.state.name===name && !document.querySelector('#drawer').open,file);
      const originals = fs.readFileSync(path.join(root,'demo',file.replace('_SIM','')),'utf8').split(/\r?\n/).filter(l=>/^N\d+ G1 .*A3=/.test(l)).map(line=>line.match(/[XYZ]([\d.+-]+)|[ABC]3=([\d.+-]+)/g).map(w=>Number(w.replace(/^[ABC]3=|^[XYZ]/,''))));
      const checked = await page.evaluate(originals=>{
        const {state,scene}=studio, rows=state.text.split(/\r?\n/);
        const points=state.points.filter(p=>/^N\d+ G1 /.test(rows[p.line]));
        let maxTip=0,maxAxis=0;
        for(const [i,p] of points.entries()) {
          const source=originals[i], local=scene.stockPathPoint(p,p,0), mm=scene.world([1,0,0]).x;
          maxTip=Math.max(maxTip,Math.hypot(local.x/mm-source[0],-local.z/mm-source[1],(local.y-scene.workOrigin.y)/mm-source[2]));
          const [x,z,negY]=p.toolAxis;
          maxAxis=Math.max(maxAxis,Math.hypot(x-source[3],-negY-source[4],z-source[5]));
        }
        return {issue:state.issue,trajectoryPoints:points.length,maxTip,maxAxis};
      },originals);
      assert.equal(checked.issue,null); assert.equal(checked.trajectoryPoints,1764); assert.ok(checked.maxTip<.00001 && checked.maxAxis<1e-6,JSON.stringify(checked));
      if (variant==='AIR') {
        const radius = async value => {
          await page.locator('[data-page=tools]').click();
          await page.selectOption('#library-tool','2');
          await page.locator('#library-form [name=radius]').fill(value);
          await page.locator('#library-form').getByText('保存刀具参数',{exact:true}).click();
          await close();
        };
        await radius('4');
        await page.locator('#play').click();
        const blocked = await page.evaluate(()=>({running:studio.state.running, next:studio.state.operateRecovery?.next}));
        assert.equal(blocked.running,false); assert.match(blocked.next,/T02.*半径 3/);
        await radius('3');
      }
      await page.locator('#play').click();
      assert.equal(await page.evaluate(()=>studio.state.running || studio.state.alarm),true);
      // 用同一个插补器消费虚拟帧时间，覆盖全部扫描往返和退刀，保留真实材料更新。
      const result=await page.evaluate(()=>{
        const {scene,state}=studio;
        let t=performance.now(),frames=0,peak=0;
        while(state.running && frames++<20000) {
          t+=250; scene.onFrame(t); scene.animateMachine(.25);
          if(scene.spindleRunning) peak=Math.max(peak,scene.spindleRpm);
        }
        const surface=scene.millSurface;
        const height=(x,y)=>surface.values[Math.round((y-surface.startY)/surface.cellY)*(surface.nx+1)+Math.round((x-surface.startX)/surface.cellX)];
        return {frames,peak,alarm:state.alarm,progress:state.progress,active:scene.spindleRunning,tool:scene.mountedTool,
          removedVertices:surface.removedVertices,depth:surface.maxDepthMm,center:height(0,0),flank:height(8,8)};
      });
      assert.equal(result.progress,1); assert.equal(result.alarm,''); assert.equal(result.active,false); assert.equal(result.peak,3000); assert.equal(result.tool,2);
      if(variant==='AIR') assert.equal(result.removedVertices,0);
      else {assert.ok(result.removedVertices>0 && result.depth>1.5); assert.ok(result.center>-.05 && result.flank<-.8,JSON.stringify(result));}
      proof.programs[variant]={...checked,...result};
      console.log(variant,JSON.stringify(proof.programs[variant]));
    }
    assert.deepEqual(proof.errors,[]);
    fs.writeFileSync(path.join(root,'.codex/tool-library-r50.json'),JSON.stringify(proof,null,2));
    console.log('PASS 三系统刀表、正反转与停止、两份完整 R50 程序');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
