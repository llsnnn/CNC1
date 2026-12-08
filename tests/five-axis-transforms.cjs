// 日期：2026-11-21。执行者：Codex。用实际回放验证刀尖、体素和工件坐标。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('./operate-actions.cjs');

const root = path.resolve(__dirname, '..');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8875/';
const reportPath = path.join(root, '.codex', 'five-axis-transforms-browser.json');
const stockHeight = 36;
const toolTip = [15, 0, 10];
const program = fs.readFileSync(path.join(root, 'demo', 'FIVE_AXIS_TRANSFORMS.MPF'), 'utf8');
const workspace = {
  format: 'bo-cnc-workspace', version: 4, system: 'five-axis',
  program: { name: 'FIVE_AXIS_TRANSFORMS.MPF', text: program },
  settings: { stock: [96, 80, stockHeight], stockShape: 'box', voxelResolutionMm: 1, shadows: false },
  controller: { setupTool: 1, workOffsets: { 54: [0, 0, 0] }, tools: {
    1: { name: '回归测试 T1', shape: 'flat', radius: 4, cuttingLength: 20, physicalLength: 0 },
  } },
};

const distance = (actual, expected) => Math.hypot(...actual.map((value, axis) => value - expected[axis]));
function near(actual, expected, tolerance, name) {
  assert.ok(distance(actual, expected) < tolerance, `${name}：实测 ${actual}，预期 ${expected}`);
}

async function readPose(page) {
  return page.evaluate(() => {
    const { state, scene } = studio;
    const local = scene.stock.worldToLocal(scene.tool.getWorldPosition(scene.tool.position.clone()));
    const { scale } = scene.modelSyncState();
    const cursor = (state.displayedVoxelProgress ?? state.progress) * (state.points.length - 1);
    return {
      progress: state.progress, cursor, alarm: state.alarm, rotary: { ...scene.currentRotary },
      machine: [...scene.currentPoint], part: [local.x / scale, -local.z / scale, (local.y - scene.workOrigin.y) / scale],
      readout: [...'XYZ'].map(axis => Number(document.querySelector(`[data-position-value="${axis}"]`)?.textContent ?? NaN)),
      removal: scene.inspectMaterialRemoval(),
      materialSamples: [[22, 0, -2], [22, 8, -2]].map(point => scene.voxelStock.isSolidAt(point)),
    };
  });
}

async function executeSection(page) {
  const previous = await page.evaluate(() => studio.state.progress);
  await page.locator('#cnc-cycle-start').click();
  await page.waitForFunction(progress => studio.state.alarm || (!studio.state.running && studio.state.progress > progress + 1e-7), previous,
    { timeout: 30000, polling: 30 });
  await page.waitForFunction(() => {
    const cut = studio.scene.inspectMaterialRemoval();
    return !cut.meshPending && !cut.pendingSegments && !cut.gpuPending;
  }, null, { timeout: 30000, polling: 30 });
  const pose = await readPose(page);
  assert.equal(pose.alarm, '');
  return pose;
}

(async () => {
  const { Vector3 } = await import('three');
  const assembly = JSON.parse(fs.readFileSync(path.join(root, 'assets', 'machines', 'dmg75', 'assembly.json'), 'utf8'));
  const cadPoint = point => {
    const delta = point.map((value, axis) => value - assembly.workAnchorCadMm[axis]);
    return new Vector3(...[...'xyz'].map((axis, i) => assembly.axesCad[axis].reduce((sum, entry, j) => sum + entry * delta[j], 0) - (i === 2 ? stockHeight : 0)));
  };
  const pivotA = cadPoint(assembly.aPivotCadMm), pivotC = cadPoint(assembly.cPivotCadMm);
  const xAxis = new Vector3(1, 0, 0), yAxis = new Vector3(0, 1, 0), zAxis = new Vector3(0, 0, 1);
  const radians = angle => angle * Math.PI / 180;
  const expectedMachine = (point, { A, C }) => new Vector3(...point)
    .sub(pivotC).applyAxisAngle(zAxis, radians(C)).add(pivotC)
    .sub(pivotA).applyAxisAngle(xAxis, radians(A)).add(pivotA).toArray();
  const report = { date: new Date().toISOString(), executor: 'Codex', url, errors: [], pass: false };
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 820 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    const loaded = await page.evaluate(fixture => studio.applyWorkspace(fixture), workspace);
    assert.equal(loaded.loaded, true, JSON.stringify(loaded));
    await page.waitForFunction(() => studio.state.loaded && studio.scene.voxelBaselineReady);
    assert.equal(await page.evaluate(() => studio.state.issue), null);
    await page.evaluate(() => {
      studio.scene.renderer.setPixelRatio(.65);
      studio.scene.setMachineMode('hidden');
      studio.state.rapidOverride = 300;
    });
    await page.locator('[data-page=cnc]').click();
    for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await page.locator('#' + id).click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    await page.getByRole('button', { name: '实际值 机床', exact: true }).click();

    await page.evaluate(() => {
      const { state, scene } = studio;
      const frame = scene.onFrame;
      window.transformSamples = [];
      scene.onFrame = time => {
        frame(time);
        const A = scene.currentRotary.A, C = scene.currentRotary.C;
        if (!state.running || A < 8 || A > 32 || Math.abs(C - A * 75 / 40) > .001 || scene.spindleRunning) return;
        const local = scene.stock.worldToLocal(scene.tool.getWorldPosition(scene.tool.position.clone()));
        const { scale } = scene.modelSyncState();
        window.transformSamples.push({ A, C, machine: [...scene.currentPoint],
          part: [local.x / scale, -local.z / scale, (local.y - scene.workOrigin.y) / scale] });
      };
    });

    const tcp = report.tcp = await executeSection(page);
    tcp.samples = await page.evaluate(() => window.transformSamples.slice());
    assert.ok(tcp.samples.length >= 3, '中段回放采样不足');
    for (const sample of tcp.samples) {
      near(sample.part, toolTip, 1e-6, 'TCP 中途实际刀尖');
      near(sample.machine, expectedMachine(toolTip, sample), 1e-6, 'TCP 中途机床轴位置');
    }
    near(tcp.part, toolTip, 1e-6, 'TCP 段末实际刀尖');
    near(tcp.readout, toolTip, .002, 'TCP 工件坐标读数');
    assert.equal(tcp.removal.removedVoxels, 0);
    assert.deepEqual(tcp.materialSamples, [true, true]);
    console.log(`PASS TCP 中段实际刀尖与工件坐标，采样 ${tcp.samples.length} 帧`);

    const cut = report.cut = await executeSection(page);
    near(cut.part, [30, 0, -5], 1e-6, '联动切削段末实际刀尖');
    near(cut.readout, [30, 0, -5], .002, '联动切削段末工件读数');
    assert.ok(cut.removal.voxelMode && cut.removal.removedVoxels > 0, '联动切削应从实体去料');
    assert.equal(cut.removal.displayedRemovedVoxels, cut.removal.removedVoxels, '画面和已去除体素计数应同步');
    assert.deepEqual(cut.materialSamples, [false, true], '刀路中间体素被去除，邻近未触及体素保留');
    console.log(`PASS TCP 实体去料 ${cut.removal.removedVoxels} 个体素，验证刀路点及邻近余料`);

    const saved = await page.evaluate(() => JSON.parse(JSON.stringify(studio.exportWorkspace())));
    await page.reload();
    await page.waitForFunction(() => window.studio?.state.loaded);
    const restored = await page.evaluate(workspace => studio.applyWorkspace(workspace), saved);
    assert.equal(restored.restored, true, JSON.stringify(restored));
    await page.waitForFunction(() => !studio.state.running && studio.state.modal.tcp && studio.scene.voxelBaselineReady);
    const checkpoint = report.checkpoint = await readPose(page);
    near(checkpoint.machine, cut.machine, 1e-6, '断点恢复机床坐标');
    near(checkpoint.part, cut.part, 1e-6, '断点恢复工件中的刀尖');
    assert.deepEqual(checkpoint.rotary, cut.rotary);
    assert.equal(checkpoint.progress, cut.progress);
    assert.equal(checkpoint.removal.removedVoxels, cut.removal.removedVoxels);
    assert.deepEqual(checkpoint.materialSamples, cut.materialSamples);
    if (!await page.locator('.sinumerik-console').isVisible()) await page.locator('[data-page=cnc]').click();
    const machineReadout = page.getByRole('button', { name: '实际值 机床', exact: true });
    if (await machineReadout.isVisible()) await machineReadout.click();
    near((await readPose(page)).readout, cut.readout, .002, '断点恢复工件坐标读数');
    console.log('PASS TCP 断点恢复刀尖、回转轴、坐标变换和去料，保持暂停');

    const index = report.index = await executeSection(page);
    const normal = zAxis.clone().applyAxisAngle(yAxis, radians(30));
    const spindleDirection = normal.clone().applyAxisAngle(zAxis, radians(index.rotary.C)).applyAxisAngle(xAxis, radians(index.rotary.A));
    near(spindleDirection.toArray(), zAxis.toArray(), 1e-9, '倾斜平面的法线与主轴方向');
    assert.ok(Math.abs(index.rotary.A + 30) < 1e-9 && Math.abs(index.rotary.C + 90) < 1e-9, '负向定位应选 A-30°、C-90°');
    near(index.machine, [0, 0, 25], 1e-6, '分度的直线轴在原位');
    assert.equal(index.removal.removedVoxels, cut.removal.removedVoxels);
    console.log('PASS CYCLE800 对齐平面法线，分度过程保持机床 XYZ');

    const plane = report.plane = await executeSection(page);
    const planeTarget = [10, 0, 5];
    const partTarget = new Vector3(...planeTarget).applyAxisAngle(yAxis, radians(30)).add(new Vector3(4, 2, 3)).toArray();
    near(plane.part, partTarget, 1e-6, '倾斜平面实际刀尖');
    near(plane.readout, planeTarget, .002, '倾斜平面工件读数');
    near(plane.machine, expectedMachine(partTarget, plane.rotary), 1e-6, '倾斜平面机床坐标');
    await page.getByRole('button', { name: '实际值 工件', exact: true }).click();
    // 本工作区的仿真零点在台面上 466 mm，T1 的刀长差为零。
    const zeroAboveStock = 466 - stockHeight;
    near((await readPose(page)).readout, [plane.machine[0], plane.machine[1], plane.machine[2] - zeroAboveStock], .002, '切换到机床读数');
    console.log('PASS 倾斜平面定位，工件坐标与机床坐标分别核对');

    const cleared = report.cleared = await executeSection(page);
    near(cleared.machine, plane.machine, 1e-6, '取消倾斜平面保持实际 XYZ');
    assert.deepEqual(cleared.rotary, plane.rotary);
    assert.equal(cleared.removal.removedVoxels, cut.removal.removedVoxels);
    await page.getByRole('button', { name: '实际值 机床', exact: true }).click();
    near((await readPose(page)).readout, cleared.machine, .002, '平面取消后的工件坐标');
    assert.deepEqual(report.errors, []);
    console.log('PASS CYCLE800() 取消平面并保持实际刀尖和余料');
    report.pass = true;
  } catch (error) {
    report.failure = error.stack || error.message;
    console.error(report.failure);
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
