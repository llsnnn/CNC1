// 日期：2026-11-11；执行者：Codex。真实浏览器验证上电、对刀、MDI、圆弧与单段。
const {chromium}=require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const root=path.resolve(__dirname,'..'), results=[], errors=[];
let browser,page;
const check=async(name,action)=>{try{await action();results.push({name,pass:true});console.log('PASS '+name);}catch(e){results.push({name,pass:false,error:e.stack});console.log('FAIL '+name+': '+e.message);throw e;}};
const snap=()=>page.evaluate(()=>({power:studio.state.machinePower,servo:studio.state.servoReady,ref:studio.state.referenced,position:studio.state.manualPosition,modal:studio.state.modal,progress:studio.state.progress,running:studio.state.running,offsets:studio.state.controllerData.workOffsets,tools:studio.state.controllerData.tools}));
const screen=async name=>page.locator(`.cnc-screen-tab[data-screen=${name}]`).click();
const mode=async name=>page.locator(`[data-mode=${name}]`).click();
const open=async()=>{if(!await page.locator('#drawer').evaluate(x=>x.open))await page.locator('[data-page=cnc]').click();};
const mdi=async code=>{await mode('MDI');await page.locator('#mdi-input').fill(code);await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>!studio.state.running && !studio.state.mdiReturn,null,{timeout:60000}); assert.equal(await page.evaluate(()=>studio.state.alarm),'');};
const boot=async()=>{await open();await page.locator('#cnc-power').click();await page.locator('#cnc-cycle-reset').click();await page.locator('#cnc-servo').click();await mode('REF');await page.locator('#cnc-home').click();await page.waitForFunction(()=>!studio.state.running && studio.state.referenced[0]);};
(async()=>{
  browser=await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  page=await browser.newPage({viewport:{width:1600,height:1000}});
  page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8766/');await page.waitForFunction(()=>window.studio?.state.loaded);
  await page.evaluate(()=>{studio.scene.renderer.shadowMap.enabled=false;studio.scene.renderer.setPixelRatio(.75);studio.scene.resize();});
  await check('上电前轴不动，复位/伺服后仍需回参考点',async()=>{
    assert.equal((await snap()).power,false);await page.locator('#play').click();assert.equal((await snap()).running,false);
    await open();await page.locator('#cnc-power').click();await page.locator('#cnc-servo').click();assert.equal((await snap()).servo,false);
    await page.locator('#cnc-cycle-reset').click();await page.locator('#cnc-servo').click();await page.locator('#cnc-cycle-start').click();assert.equal((await snap()).running,false);
    await mode('REF');await page.locator('#cnc-home').click();await page.waitForFunction(()=>!studio.state.running&&studio.state.referenced.every(Boolean));
    assert.deepEqual((await snap()).ref,[true,true,true]);
  });
  await check('JOG 接触点按轴写入 G54；其他轴偏置保留',async()=>{
    await mode('JOG');await page.locator('[data-jog=X][data-direction="1"]').click();
    await screen('OFFSET');await page.locator('#touch-axis').selectOption('0');await page.locator('#touch-known').fill('10');await page.locator('#touch-form button[type=submit]').click();
    assert.equal((await snap()).offsets[54][0],-9);assert.deepEqual((await snap()).offsets[54].slice(1),[0,0]);
    await screen('POS');const row=await page.locator('[data-position-value=X]').textContent();assert.equal(row,'10.000');
    await mdi('G90G54G0X0');assert.ok(Math.abs((await snap()).position[0]+9)<1e-6);
  });
  await check('MDI 无轴移动也执行M3/S、M8、M5/M9并保持模态',async()=>{
    await mdi('S1200M3M8');assert.equal(await page.evaluate(()=>studio.scene.spindleRunning),true);assert.equal(await page.evaluate(()=>studio.scene.coolantOn),true);
    await mdi('G91G0X1');assert.ok(Math.abs((await snap()).position[0]+8)<1e-6);await mdi('X1');assert.ok(Math.abs((await snap()).position[0]+7)<1e-6);
    await mdi('M5M9');assert.equal(await page.evaluate(()=>studio.scene.spindleRunning),false);assert.equal(await page.evaluate(()=>studio.scene.coolantOn),false);
  });
  await check('刀长接触测量→G43 H1 轴机械量与刀尖位置分离',async()=>{
    await mdi('G90G0Z0');await screen('OFFSET');await page.locator('[data-offset-page=tool]').click();
    await page.locator('[data-tool-field=physicalLength]').fill('20');await page.locator('[data-tool-field=physicalLength]').dispatchEvent('change');
    assert.equal((await snap()).position[2],-20);await mdi('G49G90G0Z20');await screen('OFFSET');
    await page.locator('#touch-target').selectOption('length');await page.locator('#touch-axis').selectOption('2');await page.locator('#touch-known').fill('0');await page.locator('#touch-form button[type=submit]').click();
    assert.equal((await snap()).tools[1].length,20);await mdi('G43H1G0Z5');assert.equal((await snap()).position[2],5);
    await screen('POS');await page.locator('[data-position-page=machine]').click();assert.equal(await page.locator('[data-position-value=Z]').textContent(),'25.000');
    await page.screenshot({path:path.join(root,'screenshots/teaching-tool-length.png')});
    await mdi('G49');
  });
  await check('实际刀长非零时REF返回机械参考点，机床锁定不建立参考',async()=>{
    await mode('REF');await page.locator('#cnc-home').click();await page.waitForFunction(()=>!studio.state.running&&!studio.state.mdiReturn);
    assert.equal((await snap()).position[2],30);
    await screen('POS');await page.locator('[data-position-page=machine]').click();assert.equal(await page.locator('[data-position-value=Z]').textContent(),'50.000');
    await page.locator('#cnc-machine-lock').click();await page.locator('#cnc-home').click();assert.equal((await snap()).running,false);await page.locator('#cnc-machine-lock').click();
  });
  await check('AUTO继承MDI建立的G55/G43，补偿不会在循环启动时丢失',async()=>{
    await page.evaluate(()=>studio.applyFile('MODAL-AUTO.cnc','G0X10Z5\nM30'));await open();
    await screen('OFFSET');await page.locator('[data-offset-page=work]').click();
    for(const [axis,value]of [[0,25],[2,2]]){const field=page.locator(`[data-work-offset="55"][data-axis-index="${axis}"]`);await field.fill(String(value));await field.dispatchEvent('change');}
    await mdi('G90G55G43H1G0Z5');await mode('AUTO');await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>!studio.state.running&&studio.state.progress===1);
    assert.equal((await snap()).modal.workSystem,55);assert.equal((await snap()).modal.lengthMode,43);
    const position=await page.evaluate(()=>studio.scene.currentPoint);assert.ok(Math.abs(position[0]-35)<1e-6);assert.ok(Math.abs(position[2]-7)<1e-6);
    await mdi('G54G49G0X0Y0Z50M5M9');
  });
  await check('手动主轴/冷却与MDI模态同步，无M指令的轴块保持辅助状态',async()=>{
    await mdi('S900M5M9');await mode('JOG');await page.locator('#cnc-spindle').click();await page.locator('#cnc-coolant').click();
    assert.equal((await snap()).modal.spindle,1);assert.equal((await snap()).modal.coolant,true);
    await mdi('G90G0X1');assert.equal(await page.evaluate(()=>studio.scene.spindleRunning),true);assert.equal(await page.evaluate(()=>studio.scene.coolantOn),true);
    await mdi('M5M9');
  });
  await check('暂停MDI后切换AUTO清除旧执行会话并保留真实刀位',async()=>{
    await page.evaluate(()=>studio.applyFile('AUTO-AFTER-MDI.cnc','G90G0X2\nM30'));await open();await mode('MDI');
    await page.locator('#mdi-input').fill('G90G1X100F60');await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>studio.state.running&&studio.state.elapsed>.15);await page.locator('#cnc-stop').click();
    const before=await page.evaluate(()=>[...studio.scene.currentPoint]);await mode('AUTO');
    assert.deepEqual(await page.evaluate(()=>studio.scene.currentPoint),before);assert.equal(await page.evaluate(()=>studio.state.compiled),null);assert.equal(await page.evaluate(()=>studio.state.executionPrepared),false);
    await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>!studio.state.running&&studio.state.progress===1);assert.equal(await page.evaluate(()=>studio.scene.currentPoint[0]),-7);
  });
  await check('单段保持后的辅助面板干预持续到下一条明确M指令',async()=>{
    await page.evaluate(()=>studio.applyFile('AUX-HOLD.cnc','S900M3M8\nG90G0X0\nG1X10F6000\nG1X20\nM3M8\nG1X30\nM30'));await open();await mode('AUTO');await page.locator('#cnc-single').click();
    for(let i=0;i<2;i++){await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>!studio.state.running);}
    assert.equal(await page.evaluate(()=>studio.scene.spindleRunning),true);await page.locator('#cnc-spindle').click();await page.locator('#cnc-coolant').click();
    for(let i=0;i<2;i++){await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>!studio.state.running);assert.equal(await page.evaluate(()=>studio.scene.spindleRunning),false);assert.equal(await page.evaluate(()=>studio.scene.coolantOn),false);}
    await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>!studio.state.running);assert.equal(await page.evaluate(()=>studio.scene.spindleRunning),true);assert.equal(await page.evaluate(()=>studio.scene.coolantOn),true);
    await page.locator('#cnc-single').click();await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>!studio.state.running&&studio.state.progress===1);assert.equal(await page.evaluate(()=>studio.scene.spindleRunning),false);
  });
  await check('AUTO 圆弧单段在整块结束停止，M00暂停后可续行',async()=>{
    await page.evaluate(()=>studio.applyFile('ARC-TEACHING.cnc','G90G17G54\nG0X10Y0Z25\nS1200M3\nG3X0Y10I-10F6000\nM0\nG1X-5F6000\nM30'));
    await open();await mode('AUTO');await page.locator('#cnc-single').click();
    for(let i=0;i<4;i++){await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>!studio.state.running);}
    const result=await page.evaluate(()=>{const s=studio.state,i=Math.round(s.progress*(s.points.length-1));return {p:s.points[i].p,point:s.points[i],block:s.blocks.find(b=>b.id===s.points[i].block)};});
    assert.equal(result.point.line,3);assert.equal(result.point.blockEnd,true);assert.ok(Math.abs(result.p[0]+9)<1e-6);assert.ok(Math.abs(result.p[1]-10)<1e-6);
    await page.locator('#cnc-single').click();await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>!studio.state.running);assert.ok((await snap()).progress<1);
    await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>!studio.state.running&&studio.state.progress===1);assert.equal(await page.evaluate(()=>studio.scene.spindleRunning),false);
  });
  await check('进给保持与复位保留当前刀位；急停清除参考状态',async()=>{
    await page.evaluate(()=>studio.applyFile('HOLD.cnc','G90G0Z50\nG1X100F60\nM30'));await open();await mode('AUTO');await page.locator('#cnc-cycle-start').click();await page.waitForFunction(()=>studio.state.running&&studio.state.elapsed>.2);
    await page.locator('#cnc-stop').click();const before=await page.evaluate(()=>[...studio.scene.currentPoint]);await page.locator('#cnc-cycle-reset').click();const after=await page.evaluate(()=>[...studio.scene.currentPoint]);assert.deepEqual(after,before);
    await page.locator('#cnc-estop').click();assert.deepEqual((await snap()).ref,[false,false,false]);await page.locator('#cnc-estop').click();await page.locator('#cnc-cycle-reset').click();await page.locator('#cnc-servo').click();await mode('REF');await page.locator('#cnc-home').click();await page.waitForFunction(()=>!studio.state.running);
  });
  await check('宏变量页与宏程序实际展开，变量更新可保存',async()=>{
    await screen('MACRO');await page.locator('#macro-number').fill('100');await page.locator('#macro-value').fill('3');await page.locator('#macro-form button').click();
    await mdi('#1=0\nWHILE[#1LT#100]DO1\nG91G0X1\n#1=#1+1\nEND1');assert.equal(await page.evaluate(()=>studio.state.controllerData.variables[1]),3);
    await screen('OFFSET');await page.locator('[data-offset-page=work]').click();await page.screenshot({path:path.join(root,'screenshots/teaching-offset.png')});
  });
  await check('G66在定位后调用宏、G67取消且局部变量恢复',async()=>{
    await mdi('O700\nG66P701A2\nG91G0X1\nX1\nG67\nM30\nO701\n#102=#102+#1\nM99');
    assert.equal(await page.evaluate(()=>studio.state.controllerData.variables[102]),4);
    assert.equal(await page.evaluate(()=>studio.state.controllerData.variables[1]),3);
    assert.equal((await snap()).modal.modalMacro,null);
  });
  await check('子程序库导入后M98执行；JOG长按、舱门互锁可操作',async()=>{
    await page.locator('#close-drawer').click();await page.locator('#workspace-menu').click();
    const chooser=page.waitForEvent('filechooser');await page.locator('#project-subprogram').click();
    await (await chooser).setFiles({name:'O0900.cnc',mimeType:'text/plain',buffer:Buffer.from('O0900\nG91G0X2\nM99')});
    await page.waitForFunction(()=>studio.state.controllerData.programs?.O900);await page.locator('#close-drawer').click();await open();
    const before=(await snap()).position[0];await mdi('M98P900');assert.equal((await snap()).position[0],before+2);
    await mode('JOG');const button=page.locator('[data-jog=X][data-direction="1"]');await button.scrollIntoViewIfNeeded();const rect=await button.boundingBox();
    const start=(await snap()).position[0];await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down();await page.waitForTimeout(700);await page.mouse.up();assert.ok((await snap()).position[0]>start+1);
    await page.locator('#door-toggle').click();await mode('AUTO');await page.locator('#cnc-cycle-start').click();assert.equal((await snap()).running,false);await page.locator('#door-toggle').click();
  });
  await check('0iT 独立启动、X直径对刀与T0101几何补偿',async()=>{
    await page.locator('#close-drawer').click();await page.locator('#system').selectOption('turn');await page.waitForFunction(()=>studio.state.loaded&&studio.state.system==='turn');await boot();
    assert.equal(await page.locator('.cnc-axis-pad .jog-axis').count(),2);assert.deepEqual((await snap()).ref,[true,false,true]);
    await mdi('G98G0X80Z0');await screen('OFFSET');await page.locator('[data-offset-page=tool]').click();await page.locator('#touch-target').selectOption('geometry');await page.locator('#touch-axis').selectOption('0');await page.locator('#touch-known').fill('78');await page.locator('#touch-form button[type=submit]').click();assert.equal((await snap()).tools[1].geometryX,2);
    await mdi('T0101G0X80');assert.equal((await snap()).position[0],82);await mdi('G3X60Z-10I-10K0F6000');assert.ok(await page.evaluate(()=>!studio.state.alarm));
    await screen('OFFSET');await page.screenshot({path:path.join(root,'screenshots/teaching-turn-geometry.png')});
  });
  await check('页面无脚本错误与占位按键',async()=>{assert.deepEqual(errors,[]);assert.equal(await page.locator('.cnc-data-key:not(:has(svg))').count(),0);});
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(async()=>{fs.writeFileSync(path.join(root,'data/teaching-verification.json'),JSON.stringify({date:new Date().toISOString(),results,errors},null,2));await browser?.close();});
