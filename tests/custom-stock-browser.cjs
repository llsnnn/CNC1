// 日期：2026-11-23；执行者：Codex。验证自定义 STL 毛坯的界面、加工和工作区事务。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const root = path.resolve(__dirname, '..');
const output = path.join(root, '.codex', 'custom-stock-browser-report.json');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';

function boxStl(width, length, depth) {
  const x = width / 2, y = length / 2;
  const p = [[-x, -y, -depth], [x, -y, -depth], [x, y, -depth], [-x, y, -depth],
    [-x, -y, 0], [x, -y, 0], [x, y, 0], [-x, y, 0]];
  const faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
    [3, 7, 6], [3, 6, 2], [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5]];
  return `solid fixture\n${faces.map(face => `facet normal 0 0 0\n outer loop\n${face.map(i => `  vertex ${p[i].join(' ')}`).join('\n')}\n endloop\nendfacet`).join('\n')}\nendsolid fixture\n`;
}

async function setStl(page, name, contents) {
  await page.locator('#custom-stock-file').setInputFiles({ name, mimeType: 'model/stl', buffer: Buffer.from(contents) });
}

(async () => {
  const report = { date: new Date().toISOString(), executor: 'Codex', url, errors: [], passed: false };
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  let page, restoredPage;
  try {
    page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', acceptDownloads: true });
    page.setDefaultTimeout(45000);
    await page.route('**/api/voxel-gpu', route => route.fulfill({ json: { available: false, reason: 'browser regression uses CPU' } }));
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    page.on('response', response => { if (response.status() >= 400) report.errors.push(`${response.status()} ${response.url()}`); });
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    await page.selectOption('#system', 'five-axis');
    await page.waitForFunction(() => studio.state.system === 'five-axis' && studio.state.loaded && studio.scene.voxelBaselineReady);
    await page.locator('#file-input').setInputFiles({ name: 'CUSTOM_STOCK_CUT.MPF', mimeType: 'text/plain',
      buffer: Buffer.from('G0 X0 Y0 Z2 A0 C0\nS1200 M3\nG1 Z-2 F120\nG1 X3 F120\nM30', 'utf8') });
    await page.waitForFunction(() => studio.state.name === 'CUSTOM_STOCK_CUT.MPF' && studio.state.points.length > 1);
    report.program = await page.evaluate(() => ({ name: studio.state.name, pointCount: studio.state.points.length, issue: studio.state.issue }));
    assert.equal(report.program.issue, null, JSON.stringify(report.program));

    await page.locator('[data-page=settings]').click();
    await page.locator('#setting-stock').click();
    await page.selectOption('#stock-shape', 'custom-mesh');
    await setStl(page, 'broken.stl', 'solid broken\nendsolid broken\n');
    await page.waitForFunction(() => /STL 毛坯无法载入/.test(document.querySelector('#custom-stock-status')?.textContent || ''));
    report.invalidFileMessage = await page.locator('#custom-stock-status').innerText();
    assert.match(report.invalidFileMessage, /STL 毛坯无法载入/);
    await setStl(page, 'verified-block.stl', boxStl(20, 20, 6));
    await page.waitForFunction(() => document.querySelector('#custom-stock-status')?.textContent.includes('verified-block.stl · 20 × 20 × 6 mm'));
    await page.locator('#voxel-resolution').fill('1');
    await page.locator('#stock-form button[type=submit]').click();
    await page.waitForFunction(() => studio.scene.voxelStock?.shape === 'custom-mesh' && studio.scene.voxelBaselineReady);
    report.baseline = await page.evaluate(() => ({ shape: studio.scene.voxelStock.shape, resolution: studio.scene.voxelStock.resolution,
      dimensions: [...studio.scene.stockDimensions], stats: studio.scene.voxelStock.stats() }));
    assert.deepEqual(report.baseline.dimensions, [20, 20, 6]);
    assert.equal(report.baseline.shape, 'custom-mesh');
    assert.ok(report.baseline.stats.materialVoxels > 0);

    report.cut = await page.evaluate(() => {
      const { scene, state } = studio;
      const before = scene.voxelStock.stats().materialVoxels;
      const removal = scene.updateMaterialRemoval(state.points, 1, 1);
      scene.flushMaterialDisplay();
      return { before, stats: scene.voxelStock.stats(), removal: { removedVoxels: removal.removedVoxels,
        voxelResolutionMm: removal.voxelResolutionMm }, state: scene.exportMaterialState() };
    });
    assert.ok(report.cut.stats.removedVoxels > 0, 'NC 刀路应真实切除自定义 STL 材料');
    assert.ok(report.cut.stats.materialVoxels < report.cut.before);
    assert.equal(report.cut.state.geometry.shape, 'custom-mesh');
    assert.equal(report.cut.state.geometry.resolution, 1);

    await page.locator('[data-page=cnc]').click();
    await page.locator('#cnc-cycle-reset').click();
    report.reset = await page.evaluate(() => ({ running: studio.state.running, progress: studio.state.progress,
      removedVoxels: studio.scene.voxelStock.stats().removedVoxels }));
    assert.equal(report.reset.running, false);
    assert.equal(report.reset.progress, 0);
    assert.equal(report.reset.removedVoxels, report.cut.stats.removedVoxels, 'RESET 应停止周期并保留工件已去除的材料');

    await page.locator('[data-page=project]').click();
    const fiveAxisDownloadPromise = page.waitForEvent('download');
    await page.locator('#project-export').click();
    const fiveAxisDownload = await fiveAxisDownloadPromise;
    const fiveAxisPath = await fiveAxisDownload.path();
    report.fiveAxisExport = JSON.parse(fs.readFileSync(fiveAxisPath, 'utf8'));
    assert.equal(report.fiveAxisExport.system, 'five-axis');
    assert.equal(report.fiveAxisExport.checkpoint.materialState.removedVoxels, report.cut.stats.removedVoxels);
    assert.equal(report.fiveAxisExport.checkpoint.materialState.geometry.shape, 'custom-mesh');

    restoredPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    restoredPage.setDefaultTimeout(60000);
    await restoredPage.route('**/api/voxel-gpu', route => route.fulfill({ json: { available: false, reason: 'independent restore uses CPU' } }));
    restoredPage.on('pageerror', error => report.errors.push(error.message));
    restoredPage.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    await restoredPage.goto(url);
    await restoredPage.waitForFunction(() => window.studio?.state.loaded);
    await restoredPage.locator('#file-input').setInputFiles({ name: 'custom-stock-five-axis.bo-cnc.json', mimeType: 'application/json',
      buffer: fs.readFileSync(fiveAxisPath) });
    const expectedProgram = report.fiveAxisExport.program;
    const expectedRemoved = report.fiveAxisExport.checkpoint.materialState.removedVoxels;
    await restoredPage.waitForFunction(({ name, removed }) => window.studio?.state.loaded && studio.state.name === name &&
      studio.scene.voxelBaselineReady && studio.scene.voxelStock?.stats().removedVoxels === removed,
    { name: expectedProgram.name, removed: expectedRemoved }, { timeout: 45000 });
    report.fiveAxisReopen = await restoredPage.evaluate(() => studio.exportWorkspace());
    assert.deepEqual(report.fiveAxisReopen.program, report.fiveAxisExport.program);
    assert.deepEqual(report.fiveAxisReopen.checkpoint.materialState, report.fiveAxisExport.checkpoint.materialState,
      '独立浏览器页重开后体素占用与已导出的每块材料快照必须一致');
    assert.equal(report.fiveAxisReopen.checkpoint.materialState.removedVoxels, expectedRemoved);
    assert.deepEqual(report.errors, []);
    await restoredPage.close();

    if (await page.locator('#drawer').evaluate(element => element.open)) await page.keyboard.press('Escape');
    await page.locator('[data-page=settings]').click();
    await page.locator('#setting-stock').click();
    await page.selectOption('#stock-shape', 'custom-mesh');
    await setStl(page, 'broken-after-cut.stl', 'solid broken\nendsolid broken\n');
    await page.waitForFunction(() => /STL 毛坯无法载入/.test(document.querySelector('#custom-stock-status')?.textContent || ''));
    await page.locator('#stock-form button[type=submit]').click();
    await page.waitForTimeout(300);
    report.badFileApply = await page.evaluate(() => ({ name: studio.state.name, text: studio.state.text,
      stock: studio.scene.voxelStock.stats(), geometry: studio.scene.exportMaterialState().geometry,
      stockName: studio.exportWorkspace().settings.customStock.name }));
    assert.equal(report.badFileApply.name, 'CUSTOM_STOCK_CUT.MPF');
    assert.equal(report.badFileApply.stock.removedVoxels, report.cut.stats.removedVoxels,
      '坏 STL 之后按应用不能退回旧网格并清除已切材料');
    assert.equal(report.badFileApply.stockName, 'verified-block.stl');

    const thinMesh = await page.evaluate(text => {
      const bytes = new TextEncoder().encode(text);
      return import('./custom-stock.js').then(({ parseCustomStockStl }) => parseCustomStockStl(bytes.buffer, 'thin-block.stl'));
    }, boxStl(20, 20, 1));
    const beforeFailedImport = await page.evaluate(() => ({ name: studio.state.name, text: studio.state.text,
      material: studio.scene.exportMaterialState(), removed: studio.scene.voxelStock.stats().removedVoxels }));
    const emptyWorkspace = await page.evaluate(({ mesh }) => {
      const workspace = studio.exportWorkspace();
      delete workspace.checkpoint;
      workspace.system = 'five-axis';
      workspace.program = { name: 'EMPTY_STOCK_REJECT.MPF', text: 'G0 X2 Y2 Z3 A0 C0\nM30' };
      workspace.settings = { ...workspace.settings, stock: [...mesh.dimensions], stockShape: 'custom-mesh',
        customStock: mesh, voxelResolutionMm: 4, sweepOnly: false };
      return workspace;
    }, { mesh: thinMesh });
    report.emptyStockImport = await page.evaluate(async workspace => {
      const result = await studio.applyWorkspace(workspace);
      return { result, loaded: studio.state.loaded, name: studio.state.name, text: studio.state.text,
        dimensions: [...studio.scene.stockDimensions], shape: studio.scene.voxelStock?.shape,
        settingsShape: studio.exportWorkspace().settings.stockShape,
        stockName: studio.exportWorkspace().settings.customStock?.name,
        material: studio.scene.voxelStock?.exportState?.() ?? null,
        removed: studio.scene.voxelStock?.stats().removedVoxels ?? null };
    }, emptyWorkspace);
    assert.equal(report.emptyStockImport.result.loaded, false, JSON.stringify(report.emptyStockImport.result));
    assert.equal(report.emptyStockImport.name, beforeFailedImport.name, '空体素导入失败不能替换当前程序');
    assert.equal(report.emptyStockImport.text, beforeFailedImport.text);
    assert.deepEqual(report.emptyStockImport.material, beforeFailedImport.material,
      '空体素导入失败不能替换或清除已加工材料');
    assert.equal(report.emptyStockImport.settingsShape, 'custom-mesh');
    assert.equal(report.emptyStockImport.stockName, 'verified-block.stl', '空体素导入失败不能替换当前 STL 配置');
    report.emptyStockImport.expectedFailureMessage = report.emptyStockImport.result.error || null;

    if (await page.locator('#drawer').evaluate(element => element.open)) await page.keyboard.press('Escape');
    await page.selectOption('#system', 'mill');
    await page.waitForFunction(() => studio.state.system === 'mill' && studio.state.loaded && studio.scene.modelId === 'mill-original', null, { timeout: 120000 });
    await page.locator('[data-page=project]').click();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#project-export').click();
    const download = await downloadPromise;
    const savedPath = await download.path();
    report.threeAxisExport = JSON.parse(fs.readFileSync(savedPath, 'utf8'));
    assert.equal(report.threeAxisExport.system, 'mill');
    assert.notEqual(report.threeAxisExport.settings.stockShape, 'custom-mesh', '三轴工作区不能写入五轴 STL 形状');
    assert.equal(report.threeAxisExport.settings.customStock || null, null, '三轴工作区不能携带无效的自定义 STL 数据');

    await page.reload();
    await page.waitForFunction(() => window.studio?.state.loaded);
    await page.locator('#file-input').setInputFiles({ name: 'custom-stock-mill.bo-cnc.json', mimeType: 'application/json',
      buffer: fs.readFileSync(savedPath) });
    await page.waitForFunction(name => studio.state.system === 'mill' && studio.state.loaded && studio.state.name === name,
      report.threeAxisExport.program.name);
    report.threeAxisReopen = await page.evaluate(() => ({ system: studio.state.system, shape: studio.scene.stockShape,
      settingsShape: studio.exportWorkspace().settings.stockShape, mesh: studio.exportWorkspace().settings.customStock,
      dimensions: [...studio.scene.stockDimensions], model: studio.scene.modelId }));
    assert.equal(report.threeAxisReopen.shape, 'box');
    assert.notEqual(report.threeAxisReopen.settingsShape, 'custom-mesh');
    assert.equal(report.threeAxisReopen.mesh || null, null);
    assert.equal(report.threeAxisReopen.model, 'mill-original');
    assert.deepEqual(report.errors, []);
    report.passed = true;
    console.log(`PASS custom STL flow; removed=${report.cut.stats.removedVoxels}; saved/reopened as mill without STL`);
  } catch (error) {
    report.failure = error.stack || error.message;
    report.lastState = await page?.evaluate(() => ({ system: studio.state.system, loaded: studio.state.loaded,
      modelId: studio.scene.modelId, modelLoading: studio.state.modelLoading, modelError: studio.state.modelError,
      selectedSystem: document.querySelector('#system')?.value, drawerOpen: document.querySelector('#drawer')?.open,
      shape: studio.scene.stockShape, settingsShape: studio.exportWorkspace().settings.stockShape,
      stockName: studio.exportWorkspace().settings.customStock?.name })).catch(() => null);
    report.restoredPageState = await restoredPage?.evaluate(() => ({ system: studio.state.system, loaded: studio.state.loaded,
      name: studio.state.name, modelId: studio.scene.modelId, modelLoading: studio.state.modelLoading,
      modelError: studio.state.modelError, issue: studio.state.issue, shape: studio.scene.stockShape,
      baselineReady: studio.scene.voxelBaselineReady, voxelStats: studio.scene.voxelStock?.stats() })).catch(() => null);
    console.error(report.failure);
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(output, JSON.stringify(report, null, 2), 'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
