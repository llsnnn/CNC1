// 日期：2026-11-23；执行者：Codex。通过设置页检查真实总装，并构造位于主轴表面处的夹具。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader','--use-angle=swiftshader'] });
  const report = { date: new Date().toISOString(), errors: [], pass: false };
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on('pageerror', e => report.errors.push(e.message));
    await page.goto(url); await page.waitForFunction(() => window.studio?.state.loaded);
    await page.selectOption('#system', 'five-axis');
    await page.waitForFunction(() => studio.state.loaded && studio.scene.modelId === 'dmg75-sinumerik-5x');
    await page.locator('[data-page=settings]').click();
    await page.locator('#setting-cad-interference').click();
    await page.waitForFunction(() => document.querySelector('#cad-interference-result')?.textContent.length > 2);
    report.defaultText = await page.locator('#cad-interference-result').innerText();
    assert.match(report.defaultText, /检查.*对部件/);
    const box = await page.evaluate(async () => {
      const { scene } = studio, { Vector3 } = await import('three');
      const part = scene.machine.getObjectByName('occ-140-0');
      const point = scene.stock.worldToLocal(part.localToWorld(new Vector3().fromBufferAttribute(part.geometry.attributes.position, 0)));
      return { center: [point.x/2.1, -point.z/2.1, (point.y-scene.workOrigin.y)/2.1], size: [10,10,10] };
    });
    await page.locator('#setting-stock').click();
    await page.locator('#fixture-boxes').fill([...box.center, ...box.size].join(' '));
    await page.locator('#stock-form button[type=submit]').click();
    await page.locator('[data-page=settings]').click();
    await page.locator('#setting-cad-interference').click();
    await page.waitForFunction(() => document.querySelector('#cad-interference-result')?.textContent.includes('fixture-box-1'));
    report.fixtureText = await page.locator('#cad-interference-result').innerText();
    report.poses = await page.evaluate(async () => {
      const { scene } = studio, model = scene.modelAdapter;
      const home = [...scene.currentPoint], rotary = { ...scene.currentRotary };
      const cases = [];
      try {
        for (const [x,y,z,a,c] of [[0,0,50,0,0],[0,0,-40,90,0],[0,80,-20,90,0],[0,0,0,75,0],[0,-60,0,-70,50]]) {
          scene.setPosition([x,y,z],{A:a,B:0,C:c});
          model.validateState(scene.modelSyncState());
          const started = performance.now();
          const result = await model.inspectCadInterference();
          cases.push({ pose:[x,y,z,a,c], ms:performance.now()-started, ...result });
        }
      } finally { scene.setPosition(home,rotary); }
      return cases;
    });
    assert.ok(report.poses.some(pose => pose.candidates === 0 && pose.builtTrees === 0));
    assert.ok(report.poses.some(pose => pose.contacts.some(pair => pair.kind === 'surface')), '倾斜转台应检出与主轴装配的实际三角面接触');
    assert.deepEqual(report.errors, []); report.pass = true;
    console.log(JSON.stringify(report));
  } finally {
    fs.writeFileSync(path.join(__dirname,'../.codex/cad-interference-browser-report.json'), JSON.stringify(report,null,2),'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
