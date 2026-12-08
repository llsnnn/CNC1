// 日期：2026-11-21。执行者：Codex。通过实际导入与面板启动验证长程序及首段去料。
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('./operate-actions.cjs');

const root = path.resolve(__dirname, '..');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8877/';
const workspacePath = path.join(root, 'demo', 'DMU75_RABBIT_SIM.bo-cnc.json');
const reportPath = path.join(root, '.codex', 'rabbit-workspace-browser.json');
const programName = 'DMU75_RABBIT_SIM.MPF';
const workspaceDigest = () => createHash('sha256').update(fs.readFileSync(workspacePath)).digest('hex');

async function verify(page, report) {
  await page.goto(url);
  await page.waitForFunction(() => window.studio?.state.loaded);
  await page.evaluate(() => {
    studio.scene.renderer.shadowMap.enabled = false;
    studio.scene.renderer.setPixelRatio(.6);
  });
  const uploadStart = Date.now();
  report.workspaceSha256 = workspaceDigest();
  await page.locator('#file-input').setInputFiles(workspacePath);
  await page.waitForFunction(name => window.studio?.state.name === name && studio.state.loaded && !studio.state.modelLoading, programName);
  await page.waitForFunction(() => studio.scene.voxelBaselineReady);
  report.loaded = await page.evaluate(() => {
    const { state, scene } = studio;
    const source = state.text.split(/\r?\n/);
    const operations = source.filter(line => /^;\s*工序\s+\d+/.test(line)).length;
    const skipped = source.filter(line => /^;\s*跳过工序\s+\d+/.test(line)).length;
    let simultaneous = 0;
    for (let index = 1; index < state.points.length; index++) {
      const previous = state.points[index - 1], current = state.points[index];
      if (!current.noCut && current.workSegment && Math.abs(previous.rotary.A - current.rotary.A) > 1e-6
          && Math.abs(previous.rotary.C - current.rotary.C) > 1e-6) simultaneous++;
    }
    return {
      system: state.system, model: scene.modelId, issue: state.issue, lines: source.length,
      size: state.text.length, points: state.points.length, operations, skipped, simultaneous,
      finalBlock: source.findLast(line => line.trim() && !line.startsWith(';')),
      stock: scene.stockDimensions, material: scene.inspectMaterialRemoval(),
      persistentBytes: localStorage.getItem('bo-cnc-controller-data-v1')?.length || 0,
      webgl: !scene.renderer.getContext().isContextLost(),
    };
  });
  report.loaded.wallMs = Date.now() - uploadStart;
  assert.equal(report.loaded.system, 'five-axis');
  assert.equal(report.loaded.model, 'dmg75-sinumerik-5x');
  assert.equal(report.loaded.issue, null);
  assert.equal(report.loaded.operations + report.loaded.skipped, 55, '保留源工序总数及跳过记录');
  assert.ok(report.loaded.points > 500000);
  assert.ok(report.loaded.simultaneous > 0);
  assert.equal(report.loaded.finalBlock, 'M30');
  assert.ok(report.loaded.material.voxelMode && report.loaded.material.materialVoxels > 0);
  assert.ok(report.loaded.persistentBytes < 500000, '长程序不能占用持久刀表空间');
  assert.ok(report.loaded.webgl);
  console.log(`PASS 导入 ${report.loaded.lines} 行、${report.loaded.points} 点、${report.loaded.operations} 道仿真工序`);

  await page.locator('[data-page=cnc]').click();
  for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await page.locator('#' + id).click();
  await referenceAxes(page);
  await page.locator('[data-mode=AUTO]').click();
  const start = Date.now();
  await page.locator('#cnc-cycle-start').click();
  await page.waitForFunction(() => studio.state.running || studio.state.alarm, null, { timeout: 180000 });
  report.preflight = await page.evaluate(() => ({
    running: studio.state.running, issue: studio.state.issue, alarm: studio.state.alarm,
    prepared: studio.state.executionPrepared, blocks: studio.state.blocks.length, finalPoint: studio.state.points.at(-1)?.line,
  }));
  report.preflight.wallMs = Date.now() - start;
  assert.equal(report.preflight.alarm, '', JSON.stringify(report.preflight));
  assert.equal(report.preflight.prepared, true);
  assert.equal(report.preflight.blocks, report.loaded.points - 1);
  console.log(`PASS 面板启动及全程行程预检 ${report.preflight.blocks} 段`);
  await page.locator('#close-drawer').click();

  // 用物理动画的同一帧入口加速前段，记录停留前后的实体变化及刀尖姿态。
  report.replay = await page.evaluate(async () => {
    const { state, scene } = studio;
    const onFrame = scene.onFrame;
    scene.onFrame = null;
    scene.voxelGpu = null;
    scene.voxelSegmentBudget = Infinity;
    scene.voxelCutBudgetMs = Infinity;
    scene.voxelMeshBudget = Infinity;
    scene.voxelMeshBudgetMs = Infinity;
    state.speed = 100000;
    state.rapidOverride = 10000;
    const firstSpot = state.points.findIndex(point => point.tool === 2 && !point.noCut && point.workSegment?.end[2] === -1.3);
    const deepDrill = state.points.findIndex(point => point.tool === 3 && !point.noCut && point.workSegment?.end[2] === -22.5022);
    const firstTiltedCut = state.points.findIndex((point, index) => index > deepDrill && !point.noCut && Math.abs(point.rotary.A) > 20);
    const firstLinkedCut = state.points.findIndex((point, index, points) => index > firstTiltedCut && !point.noCut &&
      Math.abs(point.rotary.A - points[index - 1].rotary.A) > 1e-6 && Math.abs(point.rotary.C - points[index - 1].rotary.C) > 1e-6);
    if (!(0 < firstSpot && firstSpot < deepDrill && deepDrill < firstTiltedCut && firstTiltedCut < firstLinkedCut)) {
      scene.onFrame = onFrame;
      throw new Error(`关键刀路点顺序错误 ${firstSpot}/${deepDrill}/${firstTiltedCut}/${firstLinkedCut}`);
    }
    const phases = new Set(), seenTools = new Set();
    const proof = { firstSpot, deepDrill, firstTiltedCut, firstLinkedCut, pose: null, spot: null, drill: null };
    let time = performance.now(), frames = 0;
    try {
      while (state.running && frames++ < 12000) {
        time += 250;
        onFrame(time);
        scene.animateMachine(.25);
        seenTools.add(scene.mountedTool);
        if (scene.isToolChanging()) phases.add(scene.inspectToolChange().phase);
        const removal = scene.inspectMaterialRemoval();
        const cursor = removal.displayedProgress * (state.points.length - 1);
        if (cursor >= firstSpot && !proof.spot) proof.spot = {
          removed: removal.displayedRemovedVoxels, material: scene.voxelStock.isSolidAt([-11.285, 9.195, -1]),
          tool: scene.mountedTool, rpm: scene.spindleRpm,
        };
        if (cursor >= deepDrill && !proof.drill) proof.drill = {
          removed: removal.displayedRemovedVoxels, material: scene.voxelStock.isSolidAt([-11.285, 9.195, -21]),
          neighbor: scene.voxelStock.isSolidAt([-6, 9.195, -21]), tool: scene.mountedTool,
        };
        if (cursor >= firstLinkedCut && Math.abs(scene.currentRotary.A) > 20 && !scene.isToolChanging()) {
          const local = scene.stock.worldToLocal(scene.tool.getWorldPosition(scene.tool.position.clone()));
          const { scale } = scene.modelSyncState();
          proof.pose = {
            rotary: { ...scene.currentRotary }, spindle: scene.spindleRunning, tool: scene.mountedTool,
            partTip: [local.x / scale, -local.z / scale, (local.y - scene.workOrigin.y) / scale],
            removed: removal.displayedRemovedVoxels, mountGap: scene.inspectModel().mountGap, cursor,
          };
          break;
        }
        if (frames % 25 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      }
      return {
        ...proof, frames, phases: [...phases], tools: [...seenTools], alarm: state.alarm,
        collisionStop: state.collisionStop, collisionReport: state.collisionReport,
      };
    } finally {
      document.querySelector('#play').click();
      scene.onFrame = onFrame;
      state.speed = 100;
      state.rapidOverride = 100;
    }
  });
  const { spot, drill, pose, tools, phases, alarm, collisionStop, collisionReport } = report.replay;
  assert.match(alarm, /第 953 行体素碰撞筛查发现刀具shank.*接触候选/);
  assert.equal(collisionStop, true);
  assert.equal(collisionReport.sourceLine, 953);
  assert.equal(collisionReport.contact.component, 'shank');
  assert.equal(collisionReport.voxelResolutionMm, 2);
  assert.ok(spot && spot.removed > 0 && !spot.material, JSON.stringify(spot));
  assert.ok(drill && drill.removed > spot.removed && !drill.material && drill.neighbor, JSON.stringify(drill));
  assert.ok(tools.includes(2) && tools.includes(3), JSON.stringify(tools));
  assert.ok(phases.length >= 3, JSON.stringify(phases));
  assert.equal(pose, null, '碰撞报警后不能继续进入后续五轴精加工');
  assert.equal(workspaceDigest(), report.workspaceSha256, '验收期间工作区文件不得替换');
  console.log(`PASS 点孔、逐段钻孔和实际换刀；第 ${collisionReport.sourceLine} 行刀杆接触候选导致仿真报警暂停`);
}

(async () => {
  const report = { date: new Date().toISOString(), executor: 'Codex', url, errors: [], passed: false };
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 850 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(120000);
    page.on('pageerror', error => report.errors.push(error.message));
    await verify(page, report);
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.failure = error.stack || error.message;
    console.error(report.failure);
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
