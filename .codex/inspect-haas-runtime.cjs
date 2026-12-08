// 日期：2026-11-17；执行者：Codex。单次真实浏览器检查，不改用户桌面存储。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const fs = require('node:fs');
const path = require('node:path');
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors=[];page.on('pageerror',error=>errors.push(error.stack));
  await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8766/');
  await page.waitForFunction(()=>window.studio?.state.loaded);
  const result=await page.evaluate(async()=>{const result=await studio.switchMachineModel('haas-mill');studio.scene.fit('iso');return {result,model:studio.scene.inspectModel(),clearance:studio.scene.inspectMillClearance(),sceneChildren:studio.scene.scene.children.map(o=>o.name||o.type)};});
  await page.waitForTimeout(500);
  fs.mkdirSync(path.resolve('screenshots'),{recursive:true});
  await page.screenshot({path:path.resolve('screenshots/haas-runtime-full.png')});
  const axes=await page.evaluate(()=>{const s=studio.scene,points=[[0,0,50],[10,0,50],[0,10,50],[0,0,60],[10,10,60]],samples=[];for(const p of points){s.setPosition(p);samples.push(s.inspectModel());}s.setPosition([0,0,50]);return samples;});
  const output={date:new Date().toISOString(),...result,axes,errors};
  fs.writeFileSync(path.resolve('.codex/haas-runtime-inspection.json'),JSON.stringify(output,null,2));
  console.log(JSON.stringify({result:result.result,model:result.model,clearance:result.clearance,errors},null,2));
  await browser.close();
})().catch(error=>{console.error(error);process.exitCode=1;});
