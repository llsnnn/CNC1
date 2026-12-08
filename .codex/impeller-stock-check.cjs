const { chromium } = require('C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');

// 验证圆柱高度场的几何、增量切削及既有矩形毛坯行为。
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:8798/');
    await page.waitForFunction(() => window.studio?.state.loaded);
    const result = await page.evaluate(() => {
      const scene = studio.scene;
      const checkGeometry = () => {
        let finite = true, maxRadius = 0, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const mesh of [scene.millTopMesh, scene.millWallsMesh, scene.millBottomMesh]) {
          for (const key of ['position', 'normal']) {
            const a = mesh.geometry.getAttribute(key);
            for (const value of a.array) finite &&= Number.isFinite(value);
          }
        }
        const positions = scene.millTopMesh.geometry.getAttribute('position');
        for (let i = 0; i < positions.count; i++) {
          const x = positions.getX(i) / 2.1, z = positions.getZ(i) / 2.1;
          maxRadius = Math.max(maxRadius, Math.hypot(x, z));
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
        }
        const bottomNormals = scene.millBottomMesh.geometry.getAttribute('normal');
        let minBottomNormalY = Infinity, maxBottomNormalY = -Infinity;
        for (let i = 0; i < bottomNormals.count; i++) {
          minBottomNormalY = Math.min(minBottomNormalY, bottomNormals.getY(i));
          maxBottomNormalY = Math.max(maxBottomNormalY, bottomNormals.getY(i));
        }
        return { finite, maxRadius, bounds: [minX,maxX,minZ,maxZ], minBottomNormalY, maxBottomNormalY, vertices: positions.count };
      };
      scene.makeStock([160,160,92], [], { shape: 'cylinder' });
      const cylinder = { ...scene.inspectMaterialRemoval(), ...checkGeometry() };
      const sweep = scene.removeMillSweep([-10,0,-3], [10,0,-3], 3, 2);
      scene.rebuildMillStock();
      const cut = { changed: sweep, ...scene.inspectMaterialRemoval(), ...checkGeometry() };
      const poleSweep = scene.removeMillSweep([0,-80,-2], [0,-80,-2], 2, 1);
      scene.rebuildMillStock();
      const firstRow = [...scene.millSurface.values.slice(0,scene.millSurface.nx+1)];
      const pole = { changed: poleSweep, min: Math.min(...firstRow), max: Math.max(...firstRow), ...checkGeometry() };
      scene.resetMaterialRemoval();
      const reset = { ...scene.inspectMaterialRemoval(), minimum: scene.millSurface.values.reduce((a,b)=>Math.min(a,b),Infinity), ...checkGeometry() };
      scene.makeStock([160,160,92], [], { shape: 'cylinder', sweepOnly: true });
      const points = [{p:[-10,0,-3]}, {p:[10,0,-3],spindle:1000}];
      const sweepOnly = { changed: scene.removeMillSegment(points,1,0,1,3,1), ...scene.inspectMaterialRemoval() };
      let invalidDiameter;
      try { scene.makeStock([160,150,92], [], {shape:'cylinder'}); } catch(error) { invalidDiameter = error.message; }
      scene.makeStock([120,100,30]);
      const rectangle = { ...scene.inspectMaterialRemoval(), ...checkGeometry() };
      const boxCut = scene.removeMillSweep([-10,0,-3], [10,0,-3], 3, 1);
      scene.rebuildMillStock();
      const rectangleCut = { changed: boxCut, ...scene.inspectMaterialRemoval(), ...checkGeometry() };
      return { system:scene.system,cylinder,cut,pole,reset,sweepOnly,invalidDiameter,rectangle,rectangleCut };
    });
    assert.equal(result.cylinder.shape, 'cylinder');
    assert.equal(result.cylinder.vertices, 160801);
    assert.equal(result.cylinder.surfaceCellMm, 0.4);
    assert(result.cylinder.maxRadius <= 80.00001);
    for (const value of result.cylinder.bounds) assert(Math.abs(Math.abs(value)-80)<1e-6);
    assert.equal(result.cylinder.minBottomNormalY,-1);
    assert.equal(result.cylinder.maxBottomNormalY,-1);
    assert.equal(result.cut.changed,true);
    assert(result.cut.removedVertices>0);
    assert.equal(result.cut.maxDepthMm,3);
    assert.equal(result.pole.changed,true);
    assert.equal(result.pole.min,-2);
    assert.equal(result.pole.max,-2);
    assert.equal(result.reset.minimum,0);
    assert.equal(result.reset.removedVertices,0);
    assert.equal(result.reset.shape,'cylinder');
    assert.equal(result.sweepOnly.changed,false);
    assert.equal(result.sweepOnly.removedVertices,0);
    assert.match(result.invalidDiameter,/相同直径/);
    assert.equal(result.rectangle.shape,'box');
    assert.equal(result.rectangleCut.changed,true);
    assert.equal(result.rectangleCut.maxDepthMm,3);
    for (const name of ['cylinder','cut','pole','reset','rectangle','rectangleCut']) assert.equal(result[name].finite,true,name);
    assert.deepEqual(errors,[]);
    fs.writeFileSync('.codex/impeller-stock-check.json', JSON.stringify({date:new Date().toISOString(),result,errors},null,2),'utf8');
    console.log(JSON.stringify(result));
    console.log('PASS: cylinder geometry, incremental cut, pole consistency, reset, sweep-only and box regression');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
