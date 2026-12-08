// 日期：2026-11-19；执行者：Codex。实际入口、完整联动和逐点装配校验。
const {chromium} = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {referenceAxes} = require('./operate-actions.cjs');
const root = path.resolve(__dirname, '..');
const reportPath = process.env.BO_IMPELLER_REPORT
  ? path.resolve(process.env.BO_IMPELLER_REPORT)
  : path.join(root,'.codex/impeller-simulation-report.json');
const runId = new Date().toISOString().replace(/[:.]/g,'-');
const artifactStem = `${path.basename(reportPath,path.extname(reportPath))}-${runId}`;
let completed = false;

(async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  const proof = {date:new Date().toISOString(), errors:[], method:'完整程序经同一插补器加速推进；每虚拟帧250ms，进给1000倍、快速100倍，仅用于自动验收。'};
  try {
    const page = await browser.newPage({viewport:{width:1450,height:950}});
    page.setDefaultTimeout(120000);
    await page.route('**/api/voxel-gpu', route => route.fulfill({json:{available:false,reason:'本用例固定验证 CPU 路径'}}));
    page.on('pageerror', e => proof.errors.push(e.message));
    page.on('console', message => {
      if (message.text().startsWith('[叶轮完整回放]')) console.log(message.text());
      if (message.type()==='error') console.error(message.text());
    });
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8799/');
    try {
      await page.waitForFunction(() => window.studio?.state.loaded,undefined,{polling:100});
    } catch (error) {
      proof.startup=await page.evaluate(()=>({title:document.title,ready:document.readyState,studio:!!window.studio,
        system:window.studio?.state.system, indicator:document.querySelector('#loading-indicator')?.textContent}));
      throw error;
    }
    await page.evaluate(() => {studio.scene.renderer.shadowMap.enabled=false; studio.scene.renderer.setPixelRatio(.65);});
    // 通过原始工作区文件加载，确认移除项目入口后底层导入仍可用。
    await page.evaluate(async()=>{
      const response=await fetch('./demo/DMU75_IMPELLER_FULL_SIM.bo-cnc.json');
      if(!response.ok) throw new Error(`叶轮工作区读取失败：${response.status}`);
      const result=await studio.applyWorkspace(await response.json());
      if(!result?.loaded) throw new Error('叶轮工作区未载入');
    });
    await page.waitForFunction(() => studio.state.loaded && studio.state.name==='DMU75_IMPELLER_FULL_SIM.MPF' && !studio.state.modelLoading);
    try {
      await page.waitForFunction(() => studio.scene.voxelBaselineReady, undefined,
        { timeout: Number(process.env.BO_VOXEL_BASELINE_TIMEOUT_MS || 120000) });
    } catch (error) {
      proof.baseline = await page.evaluate(() => ({ ready: studio.scene.voxelBaselineReady,
        building: studio.scene.voxelBaselineBuilding, dirty: studio.scene.voxelStock?.dirtyChunks.size,
        restorePending: studio.scene.voxelRestoreQueue?.length - studio.scene.voxelRestoreCursor,
        chunks: studio.scene.voxelStock?.chunks.size, meshes: studio.scene.voxelMeshes.size,
        removed: studio.scene.voxelStock?.removedVoxels, progress: studio.scene.cutProgress,
        target: studio.scene.voxelTargetProgress, manual: studio.state.manual, running: studio.state.running,
        points: studio.state.points.length }));
      throw error;
    }
    proof.loaded = await page.evaluate(() => ({system:studio.state.system, profile:studio.state.controllerProfile,
      model:studio.scene.modelId, points:studio.state.points.length, issue:studio.state.issue,
      dimensions:studio.scene.stockDimensions, stock:studio.scene.inspectMaterialRemoval(),
      top:{bore:studio.scene.voxelStock.isSolidAt([0,0,-1]),collar:studio.scene.voxelStock.isSolidAt([15,0,-1]),
        flank:studio.scene.voxelStock.isSolidAt([60,0,-1]),lowerShoulder:studio.scene.voxelStock.isSolidAt([60,0,-75])},
      material:studio.exportWorkspace().settings.material, guideIssue:studio.scene.validateModelMotion(studio.state.points),
      persistentBytes:localStorage.getItem('bo-cnc-controller-data-v1')?.length || 0,
      tools:Object.fromEntries([7,9,8,10].map(n => [n, studio.state.controllerData.tools[n]]))}));
    assert.equal(proof.loaded.issue, null);
    assert.equal(proof.loaded.guideIssue, null);
    assert.equal(proof.loaded.system, 'five-axis');
    assert.equal(proof.loaded.profile, 'sinumerik-840dsl');
    assert.equal(proof.loaded.model, 'dmg75-sinumerik-5x');
    assert.deepEqual(proof.loaded.dimensions,[161,161,92]);
    assert.equal(proof.loaded.stock.shape,'impeller-preform');
    assert.deepEqual(proof.loaded.top,{bore:false,collar:true,flank:false,lowerShoulder:true});
    assert.equal(proof.loaded.stock.materialVoxels,812936);
    assert.equal(proof.loaded.stock.sweepOnly,false);
    assert.equal(proof.loaded.stock.voxelResolutionMm,1);
    assert.equal(proof.loaded.stock.removedVoxels,0);
    assert.equal(proof.loaded.material,'Ti6Al4V');
    assert.ok(proof.loaded.persistentBytes<500000);
    assert.equal(proof.loaded.tools[8].ballRadius,4);
    assert.equal(proof.loaded.tools[10].ballRadius,3);
    console.log('PASS 完整工作区入口、原始预车削毛坯、材料、刀表及全部滑座支承范围');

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
    await page.waitForFunction(() => studio.state.running || studio.state.alarm, undefined, {timeout:15000});
    assert.equal(await page.evaluate(()=>studio.state.running || studio.state.alarm),true);
    proof.execution = await page.evaluate(async () => {
      const {scene,state}=studio;
      // 完整程序终态由快速前进验证；逐帧保时预算另由实时回放用例验收。
      scene.voxelGpu=null;
      scene.voxelSegmentBudget=Infinity;
      scene.voxelCutBudgetMs=Infinity;
      scene.voxelMeshBudget=Infinity;
      scene.voxelMeshBudgetMs=Infinity;
      state.speed=100000; state.rapidOverride=10000;
      const started=performance.now();
      const onFrame=scene.onFrame;
      scene.onFrame=null;
      let time=started,frames=0,peakRpm=0,maxMountGap=0,lastReport=started;
      const toolOrder=[],phases=new Set(),rotary=[];
      try {
        while(state.running && frames++<30000) {
          time+=250;
          onFrame(time);
          scene.animateMachine(.25);
          if(toolOrder.at(-1)!==scene.mountedTool) toolOrder.push(scene.mountedTool);
          if(scene.isToolChanging()) phases.add(scene.inspectToolChange().phase);
          if(scene.spindleRunning) peakRpm=Math.max(peakRpm,scene.spindleRpm);
          if(frames%30===0) {
            maxMountGap=Math.max(maxMountGap,scene.inspectModel().mountGap);
            rotary.push([scene.currentRotary.A,scene.currentRotary.C]);
          }
          if(performance.now()-lastReport>15000) {
            lastReport=performance.now();
            console.log(`[叶轮完整回放] ${(state.progress*100).toFixed(1)}% · ${scene.inspectMaterialRemoval().removedVolumeMm3} mm³`);
          }
          if(frames%30===0) await new Promise(resolve=>setTimeout(resolve,0));
        }
      } finally {
        scene.onFrame=onFrame;
        state.speed=100;
        state.rapidOverride=100;
      }
      const outerTopResiduals=[40,50,60,70].flatMap(radius=>Array.from({length:24},(_,i)=>{
        const angle=2*Math.PI*i/24;
        return scene.voxelStock.isSolidAt([radius*Math.cos(angle),radius*Math.sin(angle),-1]);
      })).filter(Boolean).length;
      return {frames,peakRpm,maxMountGap,toolOrder,phases:[...phases],rotarySamples:rotary,outerTopResiduals,
        alarm:state.alarm,progress:state.progress,running:state.running,spindle:scene.spindleRunning,
        rotary:{...scene.currentRotary},position:[...scene.currentPoint],removal:scene.inspectMaterialRemoval(),
        blockCount:state.blocks.length,pointCount:state.points.length,elapsed:state.elapsed,wallMs:performance.now()-started};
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
    assert.ok(proof.execution.removal.removedVoxels>0);
    assert.ok(proof.execution.removal.removedVolumeMm3>0);
    assert.equal(proof.execution.outerTopResiduals,0);
    assert.equal(proof.execution.removal.materialVoxels+proof.execution.removal.removedVoxels,proof.loaded.stock.materialVoxels);
    assert.ok(Math.abs(proof.execution.removal.removedVoxels * proof.execution.removal.voxelResolutionMm ** 3 - proof.execution.removal.removedVolumeMm3) < 1e-6);
    assert.equal(proof.execution.rotary.A,0);
    assert.equal(proof.execution.rotary.C,0);
    console.log('PASS 完整124工步经换刀、主轴、A/C去料执行至M30',proof.execution.frames,proof.execution.removal.removedVolumeMm3);
    await page.evaluate(async () => {
      const {scene}=studio;
      const {Box3,Vector3}=await import('three');
      scene.setMachineMode('hidden');
      scene.path.visible=false;
      const stockBounds=new Box3().setFromObject(scene.stock);
      const center=stockBounds.getCenter(new Vector3());
      scene.controls.target.copy(center);
      scene.camera.position.copy(center).add(new Vector3(360,470,440));
      scene.controls.update();
      scene.invalidate();
    });
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await page.screenshot({path:path.join(root,`screenshots/${artifactStem}-voxel-complete.png`)});
    // 回放至指定的实际非零 A/C 切削点，等待去料和刀位达到同一姿态再截图。
    proof.pose = await page.evaluate(() => {
      const {scene,state}=studio;
      const index=state.points.findIndex((p,i)=>i>.55*state.points.length && !p.rapid && !p.noCut && p.spindle &&
        Math.abs(p.rotary?.A)>50 && Math.abs(p.rotary?.C)>30 && p.p[2]<100);
      if (index < 0) throw new Error('未找到非零 A/C 切削姿态');
      const point=state.points[index], progress=index/(state.points.length-1);
      const removal=scene.updateMaterialRemoval(state.points,progress,point.tool);
      state.manual=true;
      state.manualPosition=[...point.p];
      state.manualRotary={...point.rotary};
      state.progress=progress;
      state.modal.tool=point.tool;
      scene.makeTool(point.tool,state.controllerData.tools[point.tool]);
      scene.setPosition(point.p,point.rotary);
      document.querySelector('#dmu-spindle-view')?.click();
      const tip=scene.stockPathPoint(point,point,0), mm=scene.world([1,0,0]).x;
      return {index,line:point.line,tool:point.tool,rotary:point.rotary,machine:point.p,
        localTip:[tip.x/mm,-tip.z/mm,(tip.y-scene.workOrigin.y)/mm],removal};
    });
    assert.equal(proof.pose.removal.pendingSegments,0);
    assert.equal(proof.pose.removal.meshPending,0);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await page.screenshot({path:path.join(root,`screenshots/${artifactStem}-five-axis.png`)});

    proof.undercut = await page.evaluate(() => {
      const {scene}=studio;
      scene.makeStock([20,20,20],[],{shape:'box',voxelResolutionMm:1,voxelChunkSize:8});
      scene.voxelSegmentBudget=Infinity;
      scene.voxelCutBudgetMs=Infinity;
      scene.voxelMeshBudget=Infinity;
      scene.voxelMeshBudgetMs=Infinity;
      scene.rebuildVoxelStock({budget:Infinity,timeBudgetMs:Infinity});
      const rotary={A:90,C:90};
      scene.setPosition([0,0,30],rotary);
      const scale=scene.world([1,0,0]).x;
      const toMachine = tip => {
        const world=scene.world(tip).applyMatrix4(scene.modelAdapter.tableFrame.matrixWorld);
        return [world.x/scale,-world.z/scale,(world.y-scene.workOrigin.y)/scale];
      };
      const geometry = {shape:'bull',radius:2,cornerRadius:.5,cuttingLength:20};
      const points=[{ p:toMachine([-6,0,-10]),rotary }, { p:toMachine([-7,0,-10]),rotary,tool:7,
        rapid:false,spindle:1,toolRadius:2,toolShape:'bull',toolGeometry:geometry }];
      const meshSignature = () => {
        let hash = 2166136261;
        const mix = value => { hash = Math.imul(hash ^ value, 16777619); };
        for (const [key, mesh] of [...scene.voxelMeshes].sort(([a],[b]) => a.localeCompare(b))) {
          for (const character of key) mix(character.charCodeAt(0));
          for (const value of mesh.geometry.getAttribute('position').array) mix(Math.round(value * 10000));
          for (const value of mesh.geometry.index?.array || []) mix(value);
        }
        return (hash >>> 0).toString(16);
      };
      const cavitySurface = target => {
        const stock = scene.voxelStock;
        const targetIndex = stock.index(target);
        const directions = [[-1,0,0],[1,0,0],[0,-1,0],[0,1,0],[0,0,-1],[0,0,1]];
        const origin = [-stock.width / 2, -stock.length / 2, -stock.depth];
        const candidates = [];
        for (let z = Math.max(0,targetIndex[2]-4); z <= Math.min(stock.nz-1,targetIndex[2]+4); z++)
          for (let y = Math.max(0,targetIndex[1]-4); y <= Math.min(stock.ny-1,targetIndex[1]+4); y++)
            for (let x = Math.max(0,targetIndex[0]-4); x <= Math.min(stock.nx-1,targetIndex[0]+4); x++) {
              if (stock.isSolidIndex(x,y,z)) continue;
              for (const direction of directions) {
                const neighbor = [x+direction[0],y+direction[1],z+direction[2]];
                if (!stock.isSolidIndex(...neighbor)) continue;
                const index = [x,y,z], axis = direction.findIndex(value => value !== 0);
                const expected = stock.coordinate(x,y,z);
                expected[axis] = origin[axis] + (index[axis] + (direction[axis] > 0 ? 1 : 0)) * stock.resolution;
                candidates.push({ index, direction, axis, expected,
                  distance: Math.abs(x-targetIndex[0])+Math.abs(y-targetIndex[1])+Math.abs(z-targetIndex[2]) });
              }
            }
        candidates.sort((a,b) => a.distance-b.distance);
        const scale = scene.world([1,0,0]).x;
        for (const candidate of candidates) {
          const expectedNormal = candidate.direction.map(value => -value);
          for (const mesh of scene.voxelMeshes.values()) {
            const positions = mesh.geometry.getAttribute('position').array;
            for (let vertex = 0; vertex < positions.length / 3; vertex += 4) {
              const point = offset => [
                positions[offset] / scale,
                -positions[offset+2] / scale,
                (positions[offset+1]-scene.workOrigin.y) / scale,
              ];
              const corners = [0,1,2,3].map(i => point((vertex+i)*3));
              const edgeU = corners[1].map((value, axis) => value - corners[0][axis]);
              const edgeV = corners[3].map((value, axis) => value - corners[0][axis]);
              const faceNormal = [
                edgeU[1]*edgeV[2]-edgeU[2]*edgeV[1],
                edgeU[2]*edgeV[0]-edgeU[0]*edgeV[2],
                edgeU[0]*edgeV[1]-edgeU[1]*edgeV[0],
              ];
              const normalLength = Math.hypot(...faceNormal);
              if (Math.abs(faceNormal[candidate.axis] / normalLength - expectedNormal[candidate.axis]) > 1e-6) continue;
              if (corners.some(corner => Math.abs(corner[candidate.axis]-candidate.expected[candidate.axis]) > .01)) continue;
              const otherAxes = [0,1,2].filter(axis => axis !== candidate.axis);
              if (otherAxes.every(axis => {
                const low = Math.min(...corners.map(corner => corner[axis]))-.01;
                const high = Math.max(...corners.map(corner => corner[axis]))+.01;
                return candidate.expected[axis] >= low && candidate.expected[axis] <= high;
              })) return { found:true, index:candidate.index, direction:candidate.direction, mesh:mesh.name };
            }
          }
        }
        return { found:false, candidates:candidates.length };
      };
      const snapshot = progress => {
        const stats=scene.updateMaterialRemoval(points,progress,7);
        const solid=point=>scene.voxelStock.isSolidAt(point);
        return {stats, meshSignature:meshSignature(), cavitySurface:solid([2,0,-10]) ? null : cavitySurface([2,0,-10]),
          cavity:solid([2,0,-10]), above:solid([2,0,-5]), below:solid([2,0,-15]),
          sidewall:solid([2,3,-10]), openSide:solid([9,0,-10]), back:solid([-9,0,-10])};
      };
      const before=snapshot(0), sidecut=snapshot(1), rewind=snapshot(0), replay=snapshot(1);
      return {before,sidecut,rewind,replay};
    });
    assert.equal(proof.undercut.before.cavity,true);
    assert.equal(proof.undercut.sidecut.cavity,false);
    assert.equal(proof.undercut.sidecut.openSide,false);
    for (const retained of ['above','below','sidewall','back']) assert.equal(proof.undercut.sidecut[retained],true,retained);
    assert.equal(proof.undercut.rewind.cavity,true);
    assert.equal(proof.undercut.replay.cavity,false);
    assert.equal(proof.undercut.replay.stats.removedVoxels,proof.undercut.sidecut.stats.removedVoxels);
    assert.ok(proof.undercut.sidecut.cavitySurface?.found, '侧切后的相邻保留材料必须有实际渲染的空腔边界面');
    assert.ok(proof.undercut.replay.cavitySurface?.found, '重放后空腔边界面必须再次出现在网格中');
    assert.notEqual(proof.undercut.sidecut.meshSignature,proof.undercut.before.meshSignature,
      '侧切应改变 Three.js 毛坯表面网格');
    assert.equal(proof.undercut.rewind.meshSignature,proof.undercut.before.meshSignature,
      '回退必须精确恢复基准网格');
    assert.equal(proof.undercut.replay.meshSignature,proof.undercut.sidecut.meshSignature,
      '重放必须精确恢复同一侧切网格');
    for (const step of [proof.undercut.before,proof.undercut.sidecut,proof.undercut.rewind,proof.undercut.replay]) {
      assert.equal(step.stats.meshPending,0,'快进、回退和重放完成时不能遗留待提交表面');
      assert.equal(step.stats.displayedRemovedVoxels,step.stats.removedVoxels,
        '显示表面的去料计数必须与占用体素计数一致');
    }
    console.log('PASS CAD 转台坐标链、侧切倒扣和时间轴复算');
    assert.deepEqual(proof.errors,[]);
    completed = true;
  } finally {
    const target = completed ? reportPath : path.join(path.dirname(reportPath),
      `${path.basename(reportPath,path.extname(reportPath))}.failed-${new Date().toISOString().replace(/[:.]/g,'-')}${path.extname(reportPath) || '.json'}`);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,JSON.stringify(proof,null,2));
    console.log(`仿真报告：${target}`);
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
