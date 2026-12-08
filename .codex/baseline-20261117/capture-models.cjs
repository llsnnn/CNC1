const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const fs = require('node:fs');
const path = require('node:path');
const out = path.resolve(__dirname);
const signature = page => page.evaluate(() => {
  const s = studio.scene;
  const meshes = [], names = [], positions = {};
  s.machine.traverse(o => { if (o.isMesh) { meshes.push({name:o.name, vertices:o.geometry?.getAttribute('position')?.count || 0, material:o.material?.color?.getHex?.()}); if(o.name) names.push(o.name); } });
  for (const [key, value] of Object.entries(s.axes || {})) if (value?.position) positions[key] = value.position.toArray();
  return {system: studio.state.system, modelId: s.modelId || null, machineMeshes: meshes.length, totalVertices: meshes.reduce((n,x)=>n+x.vertices,0), names:names.slice(0,80), positions, tool: s.tool.position.toArray(), stock: s.stock.position.toArray(), currentPoint:s.currentPoint, stockDimensions:s.stockDimensions, machineMode:s.machineMode, inspectMill:s.inspectMillClearance?.() || null, inspectTurn:s.inspectTurnClearance?.() || null};
});
(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'});
  const errors=[]; page.on('pageerror',e=>errors.push(e.message)); page.on('console',e=>{if(e.type()==='error')errors.push(e.text())});
  await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8766/'); await page.waitForFunction(()=>window.studio?.state.loaded);
  const models={mill:await signature(page)}; await page.screenshot({path:path.join(out,'baseline-mill.png'),fullPage:true});
  await page.selectOption('#system','turn'); await page.waitForFunction(()=>studio.state.system==='turn' && studio.state.loaded); await page.waitForTimeout(300);
  models.turn=await signature(page); await page.screenshot({path:path.join(out,'baseline-turn.png'),fullPage:true});
  models.errors=errors; models.date=new Date().toISOString(); models.viewport={width:1600,height:1000};
  fs.writeFileSync(path.join(out,'model-signatures.json'),JSON.stringify(models,null,2)); console.log(JSON.stringify(models,null,2)); await browser.close();
})().catch(e=>{console.error(e);process.exitCode=1});
