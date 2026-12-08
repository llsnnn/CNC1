// 日期：2026-11-23。执行者：Codex。用原工作区的固定程序前缀比较碰撞筛查分辨率。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('./operate-actions.cjs');

const root = path.resolve(__dirname, '..');
const workspacePath = path.join(root, 'demo', 'DMU75_RABBIT_SIM.bo-cnc.json');
const output = path.join(root, '.codex', 'rabbit-collision-precision.json');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8914/';
const sourceLine = 953;
const digest = input => createHash('sha256').update(input).digest('hex');

async function runResolution(browser, workspace, resolution) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(180000);
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    const loadStarted = Date.now();
    const loaded = await page.evaluate(async ({ workspace, resolution }) => {
      workspace.settings.voxelResolutionMm = resolution;
      const result = await studio.applyWorkspace(workspace);
      const { scene } = studio;
      // 三组使用同一 CPU 去料路径；碰撞筛查本身也在 CPU 执行。
      scene.voxelGpu = null;
      scene.renderer.shadowMap.enabled = false;
      scene.renderer.setPixelRatio(.5);
      scene.rebuildVoxelStock();
      return { ...result, issue: studio.state.issue, ready: scene.voxelBaselineReady,
        resolution: scene.voxelStock.resolution, stock: scene.stockDimensions,
        voxels: scene.inspectMaterialRemoval().materialVoxels };
    }, { workspace, resolution });
    const loadWallMs = Date.now() - loadStarted;
    assert.equal(loaded.loaded, true, JSON.stringify(loaded));
    assert.equal(loaded.issue, null);
    assert.equal(loaded.ready, true);
    assert.equal(loaded.modelId, 'dmg75-sinumerik-5x');
    assert.equal(loaded.resolution, resolution);
    assert.deepEqual(loaded.stock, workspace.settings.stock);

    await page.locator('[data-page=cnc]').click();
    for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await page.locator('#' + id).click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();

    // 在启动前收集时钟和姿态计数，计时代码调用原实现并原样返回检查结果。
    const replay = await page.evaluate(async () => {
      const { state, scene } = studio;
      const animate = scene.onFrame;
      scene.onFrame = null;
      const originalSweep = scene.inspectNonCuttingToolSweep;
      const timings = { calls: 0, sampledPoses: 0, sweepMs: 0, longestMs: 0, lastMs: null };
      scene.inspectNonCuttingToolSweep = function (...args) {
        const start = performance.now();
        const result = originalSweep.apply(this, args);
        const elapsed = performance.now() - start;
        timings.calls++;
        timings.sampledPoses += 1 + (result.sampleIndex ?? result.sampleCount);
        timings.sweepMs += elapsed;
        timings.longestMs = Math.max(timings.longestMs, elapsed);
        timings.lastMs = elapsed;
        return result;
      };
      const started = performance.now();
      try {
        scene.voxelSegmentBudget = scene.voxelMeshBudget = Infinity;
        scene.voxelCutBudgetMs = scene.voxelMeshBudgetMs = Infinity;
        state.speed = 100000;
        state.rapidOverride = 10000;
        document.querySelector('#cnc-cycle-start').click();
        for (let i = 0; i < 3000 && !state.running && !state.alarm; i++) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        if (!state.running) throw new Error(state.alarm || '前缀程序未启动');
        let time = performance.now();
        let frames = 0;
        while (state.running && frames < 10000) {
          time += 250;
          animate(time);
          scene.animateMachine(.25);
          if (++frames % 25 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        }
        if (state.running) throw new Error('在限定帧数内没有完成前缀或停机');
        const result = state.collisionReport;
        const index = state.points.findIndex(point => point.line === 952);
        if (index < 1) throw new Error('前缀程序缺少待核对的 953 行刀位');
        const first = state.points[index - 1], last = state.points[index];
        const wallMs = performance.now() - started;
        const geometry = { number: scene.mountedTool, table: state.controllerData.tools[scene.mountedTool],
          components: scene.tool.userData.nonCuttingProfile };
        const segment = { from: first.p, to: last.p, rotaryFrom: first.rotary, rotaryTo: last.rotary,
          workSegment: last.workSegment, rapid: last.rapid };
        let endpoint = null;
        if (result?.sourceLine === 953) {
          // 报警冻结在段首。临时移至同一快移段终点，仅复核此姿态，不运行后续程序或删除材料。
          const saved = [...scene.currentPoint], rotary = { ...scene.currentRotary };
          try {
            scene.setPosition(last.p, last.rotary);
            const inspection = scene.inspectNonCuttingToolStockCollision();
            // 用同一个工件点独立检查刀杆圆柱内外，排除只有体素外包容差相交的情况。
            const witness = [51.2, 95, -.5];
            const { scale } = scene.modelSyncState();
            const local = scene.tool.position.clone().set(witness[0] * scale,
              scene.workOrigin.y + witness[2] * scale, -witness[1] * scale);
            scene.tool.worldToLocal(scene.stock.localToWorld(local));
            const component = geometry.components.find(part => part.role === 'shank');
            const axial = local.y / scale, radial = Math.hypot(local.x, local.z) / scale;
            endpoint = { status: inspection.status, contacts: inspection.contacts, witness,
              cellOccupied: scene.voxelStock.isSolidAt(witness), axialMm: axial, radialMm: radial,
              insideShankByMm: Math.min(axial - component.lower, component.upper - axial, component.radius - radial) };
          } finally { scene.setPosition(saved, rotary); }
        }
        return { frames, wallMs, timings, alarm: state.alarm, collision: result, material: scene.inspectMaterialRemoval(),
          segment, endpoint, geometry, points: state.points.length };
      } finally {
        scene.inspectNonCuttingToolSweep = originalSweep;
        scene.onFrame = animate;
      }
    });
    assert.deepEqual(errors, []);
    return { resolution, loaded, loadWallMs, replay };
  } finally {
    await context.close();
  }
}

(async () => {
  const original = fs.readFileSync(workspacePath);
  const workspace = JSON.parse(original);
  const lines = workspace.program.text.split(/\r?\n/);
  const prefix = lines.slice(0, sourceLine).join('\n');
  const report = { date: new Date().toISOString(), executor: 'Codex', url, sourceLine, block: lines[sourceLine - 1],
    workspaceSha256: digest(original), prefixSha256: digest(prefix), sourceLines: lines.length,
    scope: '原工作区前 953 行，末尾追加 M30 仅封闭独立样例。各档全尺寸毛坯、原刀表、相同装夹和机床状态。仅验证仿真几何。',
    backend: 'CPU 去料与碰撞；Edge 无头模式，软件 WebGL；耗时为本次单次实测。', runs: [], passed: false };
  workspace.program.text = prefix + '\nM30';
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    for (const resolution of [2, 1, .5]) {
      const run = await runResolution(browser, workspace, resolution);
      report.runs.push(run);
      fs.writeFileSync(output, JSON.stringify(report, null, 2), 'utf8');
      console.log(JSON.stringify({ resolution, sourceLine: run.replay.collision?.sourceLine, timing: run.replay.timings,
        witness: run.replay.endpoint && [run.replay.endpoint.cellOccupied, run.replay.endpoint.insideShankByMm] }));
    }
    const baseline = report.runs[0].replay;
    assert.equal(baseline.collision?.sourceLine, sourceLine);
    assert.equal(baseline.collision.segmentIndex, 932);
    assert.equal(baseline.collision.contact.component, 'shank');
    for (const { resolution, replay } of report.runs) {
      assert.deepEqual(replay.segment, baseline.segment);
      assert.deepEqual(replay.geometry, baseline.geometry);
      assert.ok(replay.material.removedVoxels > 0);
      assert.equal(replay.collision?.sourceLine, sourceLine, JSON.stringify(replay.collision));
      assert.equal(replay.collision.voxelResolutionMm, resolution);
      assert.equal(replay.collision.contact.component, 'shank');
      assert.equal(replay.endpoint.cellOccupied, true);
      assert.ok(replay.endpoint.insideShankByMm > 0, JSON.stringify(replay.endpoint));
    }
    assert.equal(digest(fs.readFileSync(workspacePath)), report.workspaceSha256);
    report.passed = true;
  } catch (error) {
    report.failure = error.stack || error.message;
    throw error;
  } finally {
    fs.writeFileSync(output, JSON.stringify(report, null, 2), 'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
