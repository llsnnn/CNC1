const assert = require('node:assert/strict');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';
const legacy = {
  format: 'bo-cnc-workspace', version: 4, system: 'five-axis',
  program: { name: 'TOOL_ASSEMBLY.MPF', text: 'G90 G54\nM30' },
  settings: { stock: [20, 18, 16], stockShape: 'box', voxelResolutionMm: 1, shadows: false },
  controller: { setupTool: 1, tools: { 1: { shape: 'flat', radius: 2, cuttingLength: 8, physicalLength: 0 } } },
};
const assembly = { shankDiameter: 9, holderDiameter: 30, holderStart: 19 };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < .0001, `${actual} ≠ ${expected}`);

async function readGeometry(page) {
  return page.evaluate(() => {
    const { state, scene } = studio;
    const { tool } = scene;
    const modelScale = scene.world([1, 0, 0]).x;
    const size = name => {
      const node = tool.getObjectByName(name);
      if (!node) return null;
      const { height, radiusTop } = node.geometry.parameters;
      return [(node.position.y - height / 2) / modelScale, (node.position.y + height / 2) / modelScale, 2 * radiusTop / modelScale];
    };
    return { d: state.modal.d, source: tool.userData.assemblySource, cuttingLength: tool.userData.profile.cuttingLength,
      shank: size('mill-tool-shank'), holder: size('mill-tool-holder'), components: tool.userData.nonCuttingProfile };
  });
}

async function run() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    const loaded = await page.evaluate(workspace => studio.applyWorkspace(workspace), legacy);
    assert.equal(loaded.loaded, true, JSON.stringify(loaded));
    await page.waitForFunction(() => studio.scene.voxelBaselineReady);
    await page.locator('[data-page=tools]').click();
    const field = name => page.locator(`#library-form [name=${name}]`);
    const save = page.locator('#library-form button.primary-button');
    const source = page.locator('#library-assembly-source');
    assert.match(await source.innerText(), /仿真默认尺寸/);
    assert.equal(await field('shankDiameter').inputValue(), '');
    assert.equal(await (readGeometry(page)).then(item => item.components.length), 4);

    await field('shankDiameter').fill('9');
    await save.click();
    assert.equal(await page.evaluate(() => studio.state.controllerData.tools[1].assembly), undefined, '尺寸只填一项不能保存');
    await field('holderDiameter').fill('30');
    await field('holderStart').fill('7');
    await save.click();
    assert.equal(await page.evaluate(() => studio.state.controllerData.tools[1].assembly), undefined, '刀柄不能伸入当前有效刃长');
    await field('holderStart').fill('19');
    await save.click();
    assert.match(await source.innerText(), /已登记实测尺寸/);
    let geometry = await readGeometry(page);
    assert.equal(geometry.source, 'measured');
    assert.equal(geometry.cuttingLength, 8);
    near(geometry.shank[0], 8);
    near(geometry.shank[1], 19);
    near(geometry.shank[2], 9);
    near(geometry.holder[0], 19);
    near(geometry.holder[2], 30);
    assert.deepEqual(geometry.components.map(row => row.radius), [4.5, 15]);

    await page.locator('#library-add-edge').click();
    assert.equal(await page.locator('#library-edge').inputValue(), '2');
    await field('cuttingLength').fill('12');
    await field('physicalLength').fill('4');
    await page.locator('#library-form [data-tool="1"]').click();
    geometry = await readGeometry(page);
    assert.equal(geometry.d, 2);
    assert.equal(geometry.cuttingLength, 12);
    near(geometry.shank[0], 12);
    near(geometry.holder[1], 334 / 2.1 + 4);
    const saved = await page.evaluate(() => studio.exportWorkspace());
    assert.deepEqual(saved.controller.tools[1].assembly, assembly);
    assert.equal(saved.controller.tools[1].edges[2].cuttingLength, 12);
    assert.equal(saved.checkpoint.modal.d, 2);

    const restoredPage = await browser.newPage();
    restoredPage.on('pageerror', error => errors.push(error.message));
    await restoredPage.goto(url);
    await restoredPage.waitForFunction(() => window.studio?.state.loaded);
    const restored = await restoredPage.evaluate(workspace => studio.applyWorkspace(workspace), saved);
    assert.equal(restored.restored, true, JSON.stringify(restored));
    assert.deepEqual(await readGeometry(restoredPage), geometry);
    await restoredPage.locator('[data-page=tools]').click();
    for (const [key, value] of Object.entries(assembly)) {
      assert.equal(await restoredPage.locator(`#library-form [name=${key}]`).inputValue(), String(value));
    }
    for (const key of Object.keys(assembly)) await restoredPage.locator(`#library-form [name=${key}]`).fill('');
    await restoredPage.locator('#library-form button.primary-button').click();
    assert.match(await restoredPage.locator('#library-assembly-source').innerText(), /仿真默认尺寸/);
    assert.equal((await readGeometry(restoredPage)).source, 'default');
    assert.deepEqual(errors, []);
    console.log('PASS 五轴工具编辑、实测几何、D2 挂装断点恢复和恢复默认');
  } finally { await browser.close(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
