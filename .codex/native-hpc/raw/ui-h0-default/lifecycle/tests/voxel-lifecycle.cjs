// 日期 2026-11-20，执行者 Codex。使用真实 CUDA 服务验证五轴控制与实体提交边界。
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('./operate-actions.cjs');

const name = 'VOXEL_LIFECYCLE.MPF';
const origin = process.env.BO_CNC_URL || 'http://127.0.0.1:8822/';
const reportPath = path.join(__dirname, '..', '.codex', 'voxel-lifecycle-report.json');
const motions = [
  '%_N_VOXEL_LIFECYCLE_MPF',
  'G17 G90 G94 G710 G54',
  'G0 X-35 Y-17 Z12 A0 C0',
  'S2000 M3',
  'G1 Z-8 F1200',
  'G1 X35 F5000',
  'G1 Y-23',
  'G1 X-35',
  'G0 Z60',
  'M5',
  'G0 X0 Y0 A4 C12',
  'T2',
  'M6',
  'M0',
  'G0 X-35 Y17 Z12 A0 C0',
  'S2400 M3',
  'G1 Z-8 F1200',
  'G1 X35 F5000',
  'G1 Y23',
  'G1 X-35',
  'G1 Y28',
  'G1 X35',
  'G1 Y33',
  'G1 X-35',
  'G0 Z60',
  'M5',
  'M30',
].join('\n');

const fixture = {
  format: 'bo-cnc-workspace', version: 4, system: 'five-axis',
  program: { name, text: motions },
  settings: { stock: [112, 96, 32], stockShape: 'box', voxelMode: 'sparse', voxelResolutionMm: .5, voxelChunkSize: 32, shadows: false },
  controller: { setupTool: 1, workOffsets: { 54: [0, 0, 0] }, tools: {
    1: { name: '稳定性测试 T1', shape: 'flat', radius: 10, cuttingLength: 25, physicalLength: 0 },
    2: { name: '稳定性测试 T2', shape: 'ball', radius: 8, ballRadius: 8, cuttingLength: 25, physicalLength: 0 },
  } },
};

const wait = (page, condition, arg, timeout = 35000) => page.waitForFunction(condition, arg, { timeout, polling: 30 });
const cnc = async page => {
  if (!await page.locator('#drawer[open] .sinumerik-console').count()) {
    if (await page.locator('#drawer[open]').count()) await page.locator('#close-drawer').click();
    await page.locator('[data-page=cnc]').click();
  }
};
const press = (page, selector) => page.locator(selector).click();
const settle = page => wait(page, () => {
  const { scene } = studio;
  const cut = scene.inspectMaterialRemoval();
  return scene.voxelBaselineReady && !cut.gpuPending && !cut.meshPending && !cut.pendingSegments;
});

async function prepare(page, restore = false) {
  await wait(page, () => window.studio?.state.loaded);
  if (!restore) {
    const result = await page.evaluate(workspace => studio.applyWorkspace(workspace), fixture);
    assert.equal(result.loaded, true, JSON.stringify(result));
  }
  await wait(page, expected => studio.state.loaded && studio.state.name === expected && studio.scene.voxelBaselineReady, name);
  await page.evaluate(() => {
    studio.scene.renderer.setPixelRatio(.7);
    studio.scene.setMachineMode('hidden');
    studio.scene.path.visible = false;
  });
  await cnc(page);
  if (!restore) {
    for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await press(page, `#${id}`);
    await referenceAxes(page);
    await press(page, '[data-mode=AUTO]');
  }
  await page.evaluate(() => {
    // 调快测试夹具的运行时钟，避免影响切削几何和进给编程值。
    studio.state.speed = 1600;
    studio.state.rapidOverride = 800;
  });
}

async function snapshot(page) {
  return page.evaluate(async () => {
    const { scene, state } = studio;
    const chunks = [...scene.voxelStock.chunks.entries()].sort(([a], [b]) => a.localeCompare(b));
    const size = scene.voxelStock.chunkSize ** 3;
    const bytes = new Uint8Array(chunks.length * (size + 12));
    const coordinates = new DataView(bytes.buffer);
    for (const [index, [, chunk]] of chunks.entries()) {
      const offset = index * (size + 12);
      coordinates.setUint32(offset, chunk.cx);
      coordinates.setUint32(offset + 4, chunk.cy);
      coordinates.setUint32(offset + 8, chunk.cz);
      bytes.set(chunk.data, offset + 12);
    }
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map(value => value.toString(16).padStart(2, '0')).join('');
    return {
      digest, cut: scene.inspectMaterialRemoval(), position: [...scene.currentPoint], rotary: { ...scene.currentRotary },
      progress: state.progress, elapsed: state.elapsed, running: state.running, manual: state.manual,
      mountedTool: scene.mountedTool, change: scene.inspectToolChange(), spindle: scene.spindleRunning,
      coolant: scene.coolantOn, toolVisible: scene.tool.visible, executionPrepared: state.executionPrepared, alarm: state.alarm,
    };
  });
}

function sameCommitted(actual, expected) {
  assert.equal(actual.digest, expected.digest, '已提交实体必须逐块一致');
  assert.deepEqual(actual.position, expected.position, '断点刀尖坐标改变');
  assert.deepEqual(actual.rotary, expected.rotary, '断点转轴角度改变');
  assert.equal(actual.mountedTool, expected.mountedTool);
  assert.equal(actual.cut.displayedRemovedVoxels, expected.cut.displayedRemovedVoxels);
}

function readCheckpoint(payload) {
  const workspace = JSON.parse(payload.toString('utf8'));
  assert.equal(workspace.checkpoint?.version, 1, '实际下载文件应包含加工断点');
  assert.ok(workspace.checkpoint.materialState, '实际下载文件应包含实体增量');
  return workspace;
}

// GPU 真正完成后扣留响应。即使客户端请求已取消，测试仍会交付旧结果。
const holdGpuResponse = page => page.evaluate(() => {
  if (!window.lifecycleFetch) {
    const fetchOriginal = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const hold = window.lifecycleFetch;
      if (!hold.arm || init?.method !== 'POST' || !String(url).includes('/api/voxel-gpu')) return fetchOriginal(url, init);
      hold.arm = false;
      const response = await fetchOriginal(url, { ...init, signal: undefined });
      hold.status = response.status;
      await new Promise(resolve => { hold.release = resolve; });
      hold.delivered = true;
      return response;
    };
  }
  window.lifecycleFetch = { arm: true, status: null, release: null, delivered: false };
});

const awaitGpuResponse = page => wait(page, () => window.lifecycleFetch?.release && studio.scene.inspectMaterialRemoval().gpuPending);
const releaseGpuResponse = async page => {
  const status = await page.evaluate(() => {
    const hook = window.lifecycleFetch;
    hook.release();
    return hook.status;
  });
  assert.equal(status, 200, '本机 CUDA 返回实际计算结果');
  await wait(page, () => window.lifecycleFetch.delivered);
};

function injectBusyGpuOnce(page) {
  return page.evaluate(() => {
    const fetchOriginal = window.fetch.bind(window);
    const observation = window.lifecycleBusy = { attempts: 0, atRejection: null, atRetry: null };
    window.fetch = (url, init) => {
      if (init?.method === 'POST' && String(url).includes('/api/voxel-gpu')) {
        const stats = studio.scene.inspectMaterialRemoval();
        if (++observation.attempts === 1) {
          observation.atRejection = stats;
          return Promise.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '0.05' } }));
        }
        observation.atRetry ??= stats;
      }
      return fetchOriginal(url, init);
    };
  });
}

async function saveThroughUi(page) {
  if (!await page.locator('#project-export').isVisible()) await press(page, '[data-page=project]');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), press(page, '#project-export')]);
  return fs.readFile(await download.path());
}

async function importThroughUi(page, payload, filename) {
  await page.locator('#file-input').setInputFiles({ name: filename, mimeType: 'application/json', buffer: payload });
  await wait(page, () => document.querySelector('#file-input').value === '');
  await wait(page, expected => studio.state.loaded && studio.state.name === expected && studio.scene.voxelBaselineReady, name);
  await settle(page);
}

async function rejectDamagedCheckpoint(page, workspace) {
  const savedName = await page.evaluate(() => studio.state.name);
  const shadows = await page.evaluate(() => studio.scene.renderer.shadowMap.enabled);
  const previous = await snapshot(page);
  const invalid = structuredClone(workspace);
  // 保留断点版本和毛坯几何，仅截断实际删除位图，并检查其他配置是否被提前应用。
  invalid.settings.shadows = !shadows;
  assert.ok(invalid.checkpoint.materialState.chunks.length, '损坏测试需要一个实际去料分块');
  invalid.checkpoint.materialState.chunks[0].removedMask = 'AAAA';
  await page.locator('#file-input').setInputFiles({
    name: 'damaged-checkpoint.bo-cnc.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(invalid)),
  });
  await wait(page, () => document.querySelector('#file-input').value === '');
  const message = await page.locator('#toast').textContent();
  assert.match(message, /断点|材料|体素/, '应明确提示工作区断点不能恢复');
  assert.equal(await page.evaluate(() => studio.state.name), savedName);
  assert.equal(await page.evaluate(() => studio.scene.renderer.shadowMap.enabled), shadows);
  const after = await snapshot(page);
  sameCommitted(after, previous);
  assert.equal(after.progress, previous.progress);
  assert.equal(after.elapsed, previous.elapsed);
  return { message, previous, after };
}

const complete = async page => {
  await wait(page, () => !studio.state.running && studio.state.progress >= 1);
  await settle(page);
  const result = await snapshot(page);
  assert.equal(result.alarm, '');
  assert.equal(result.spindle, false);
  assert.equal(result.coolant, false);
  return result;
};

(async () => {
  const proof = { date: new Date().toISOString(), executor: 'Codex', url: origin, cases: {}, errors: [] };
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  let page;
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 820 }, acceptDownloads: true });
    page = await context.newPage();
    page.on('pageerror', error => proof.errors.push(error.message));
    await page.goto(origin);
    await prepare(page);
    await wait(page, () => studio.scene.inspectMaterialRemoval().gpuAvailable);
    proof.device = await page.evaluate(() => studio.scene.inspectMaterialRemoval().gpuDevice);

    await holdGpuResponse(page);
    await press(page, '#cnc-cycle-start');
    await awaitGpuResponse(page);
    const beforeHold = await snapshot(page);
    await press(page, '#cnc-cycle-pause');
    assert.equal(await page.evaluate(() => studio.state.running), false);
    const beforePendingExport = await snapshot(page);
    const pendingPayload = await saveThroughUi(page);
    const pendingWorkspace = readCheckpoint(pendingPayload);
    assert.equal(await page.evaluate(() => window.lifecycleFetch.delivered), false);
    assert.equal(pendingWorkspace.checkpoint.progress, beforePendingExport.cut.displayedProgress);
    await releaseGpuResponse(page);
    await cnc(page);
    await settle(page);
    const held = await snapshot(page);
    sameCommitted(held, beforeHold);
    assert.equal(held.cut.gpuBatches, beforeHold.cut.gpuBatches);
    await page.waitForTimeout(200);
    const heldLater = await snapshot(page);
    sameCommitted(heldLater, held);
    assert.equal(heldLater.progress, held.progress);
    assert.equal(heldLater.elapsed, held.elapsed);
    proof.cases.pause = held;
    console.log('PASS 真实 CUDA 在途时停止，刀位和材料停止推进');

    await press(page, '#cnc-cycle-start');
    await wait(page, () => {
      const change = studio.scene.inspectToolChange();
      if (!change.active || change.phase !== 'exchange') return false;
      // 在卸刀阶段点击真实进给保持键，避免跨帧后已经进入装刀阶段。
      document.querySelector('#cnc-cycle-pause').click();
      return true;
    });
    const pausedChange = await snapshot(page);
    assert.equal(pausedChange.change.active, true);
    assert.equal(pausedChange.change.paused, true);
    assert.equal(pausedChange.change.phase, 'exchange');
    assert.equal(pausedChange.toolVisible, false);
    assert.equal(pausedChange.spindle, false);
    assert.equal(pausedChange.coolant, false);
    await page.waitForTimeout(200);
    const heldChange = await snapshot(page);
    sameCommitted(heldChange, pausedChange);
    assert.equal(heldChange.change.progress, pausedChange.change.progress);
    const changePayload = await saveThroughUi(page);
    const changeWorkspace = readCheckpoint(changePayload);
    assert.equal(changeWorkspace.checkpoint.progress, pausedChange.cut.displayedProgress);
    await cnc(page);
    await press(page, '#cnc-cycle-start');
    await wait(page, () => !studio.state.running && !studio.scene.isToolChanging() && studio.scene.mountedTool === 2);
    await settle(page);
    const checkpoint = await snapshot(page);
    assert.equal(checkpoint.alarm, '');
    assert.equal(checkpoint.executionPrepared, true);
    assert.equal(checkpoint.change.history.filter(entry => entry.toTool === 2).length, 1);
    assert.ok(checkpoint.cut.removedVoxels > 0);
    assert.deepEqual([checkpoint.rotary.A, checkpoint.rotary.C], [4, 12]);
    proof.cases.toolChange = checkpoint;
    console.log('PASS M6 暂停冻结动画，继续后只交换一次并在 M0 停住');

    const payload = await saveThroughUi(page);
    const workspace = readCheckpoint(payload);
    assert.equal(workspace.checkpoint.progress, checkpoint.cut.cutProgress);
    await cnc(page);
    await press(page, '#cnc-cycle-start');
    const uninterrupted = await complete(page);
    assert.ok(uninterrupted.cut.removedVoxels > checkpoint.cut.removedVoxels);

    await page.reload();
    await wait(page, () => window.studio?.state.loaded);
    await importThroughUi(page, payload, 'lifecycle-checkpoint.bo-cnc.json');
    const restored = await snapshot(page);
    sameCommitted(restored, checkpoint);
    assert.equal(restored.running, false);
    assert.equal(restored.spindle, false);
    assert.equal(restored.coolant, false);
    assert.equal(restored.executionPrepared, true);
    assert.equal(restored.progress, checkpoint.progress);
    assert.equal(restored.elapsed, checkpoint.elapsed);
    await prepare(page, true);
    await wait(page, () => studio.scene.inspectMaterialRemoval().gpuAvailable);
    await injectBusyGpuOnce(page);
    await press(page, '#cnc-cycle-start');
    const resumed = await complete(page);
    sameCommitted(resumed, uninterrupted);
    const busy = await page.evaluate(() => window.lifecycleBusy);
    assert.ok(busy.atRejection && busy.atRetry, '收到 CUDA 忙响应后应再次向 CUDA 提交作业');
    assert.ok(busy.atRetry.cutProgress > busy.atRejection.cutProgress, '等待 CUDA 时 CPU 应提交程序进度');
    assert.ok(busy.atRetry.removedVoxels > busy.atRejection.removedVoxels, '等待 CUDA 时 CPU 应提交实际材料去除');
    assert.equal(busy.atRetry.gpuAvailable, true);
    assert.equal(busy.atRetry.gpuBatches, busy.atRejection.gpuBatches, '重试前没有成功的 CUDA 批次');
    assert.equal(resumed.cut.gpuAvailable, true);
    assert.ok(resumed.cut.gpuBatches > busy.atRetry.gpuBatches, '后续 CUDA 作业应成功提交');
    proof.cases.gpuBusy = busy;
    proof.cases.checkpoint = { bytes: payload.length, saved: checkpoint, restored, uninterrupted, resumed };
    console.log('PASS 下载、重新加载页面、导入并继续至 M30，终态材料相同');
    console.log('PASS HTTP 429 时 CPU 继续去料，下一批成功恢复 CUDA');
    // 通道结束后等机床完全静止，确保文件到达断点校验而非运动保护提示。
    await page.waitForTimeout(180);
    proof.cases.damagedCheckpoint = await rejectDamagedCheckpoint(page, workspace);
    console.log('PASS 损坏的材料断点被拒绝，当前程序、刀位与实体保持一致');

    await page.reload();
    await wait(page, () => window.studio?.state.loaded);
    await importThroughUi(page, changePayload, 'lifecycle-m6.bo-cnc.json');
    const restoredChange = await snapshot(page);
    sameCommitted(restoredChange, pausedChange);
    assert.equal(restoredChange.running, false);
    assert.equal(restoredChange.change.active, true);
    assert.equal(restoredChange.change.paused, true);
    assert.equal(restoredChange.change.phase, pausedChange.change.phase);
    assert.equal(restoredChange.change.progress, pausedChange.change.progress);
    assert.equal(restoredChange.toolVisible, false);
    assert.equal(restoredChange.spindle, false);
    assert.equal(restoredChange.coolant, false);
    await prepare(page, true);
    await press(page, '#cnc-cycle-start');
    await wait(page, () => !studio.state.running && !studio.scene.isToolChanging() && studio.scene.mountedTool === 2);
    await settle(page);
    const resumedChange = await snapshot(page);
    sameCommitted(resumedChange, checkpoint);
    assert.equal(resumedChange.change.history.filter(entry => entry.toTool === 2).length, 1);
    proof.cases.changeCheckpoint = { bytes: changePayload.length, saved: pausedChange, restored: restoredChange, resumed: resumedChange };
    console.log('PASS 正在换刀时保存并恢复，继续后完成一次 T1→T2 交换');

    await page.reload();
    await wait(page, () => window.studio?.state.loaded);
    await importThroughUi(page, pendingPayload, 'lifecycle-pending.bo-cnc.json');
    const restoredPending = await snapshot(page);
    sameCommitted(restoredPending, beforePendingExport);
    assert.equal(restoredPending.running, false);
    assert.equal(restoredPending.spindle, false);
    assert.equal(restoredPending.coolant, false);
    assert.equal(restoredPending.progress, beforePendingExport.cut.displayedProgress);
    proof.cases.pendingCheckpoint = { bytes: pendingPayload.length, saved: beforePendingExport, restored: restoredPending };
    console.log('PASS CUDA 结果尚未交付时可保存，恢复仅包含已提交材料与刀位');

    await prepare(page, true);
    await holdGpuResponse(page);
    await press(page, '#cnc-cycle-start');
    await awaitGpuResponse(page);
    await page.evaluate(() => {
      const { scene } = studio;
      const rebuild = scene.rebuildVoxelStock.bind(scene);
      scene.rebuildVoxelStock = options => {
        // 拦住常规帧预算的重建，保存入口仍可同步提交这批已计算的网格。
        if (options?.budget === scene.voxelMeshBudget && options?.timeBudgetMs === scene.voxelMeshBudgetMs) return 0;
        return rebuild(options);
      };
    });
    await releaseGpuResponse(page);
    await wait(page, () => {
      const { gpuPending, meshPending, removedVoxels, displayedRemovedVoxels } = studio.scene.inspectMaterialRemoval();
      return !gpuPending && meshPending > 0 && removedVoxels > displayedRemovedVoxels;
    });
    const awaitingMesh = await snapshot(page);
    const expectedPosition = await page.evaluate(progress => {
      const points = studio.state.points;
      const cursor = progress * (points.length - 1);
      const first = Math.floor(cursor), next = Math.ceil(cursor);
      return points[first].p.map((value, axis) => value + (points[next].p[axis] - value) * (cursor - first));
    }, awaitingMesh.cut.cutProgress);
    assert.notDeepEqual(awaitingMesh.position, expectedPosition, '此处应处于材料已计算、刀尖还未推进的提交间隔');
    const meshPayload = await saveThroughUi(page);
    const meshWorkspace = readCheckpoint(meshPayload);
    assert.equal(meshWorkspace.checkpoint.progress, awaitingMesh.cut.cutProgress, '保存时应发布已计算完成的切口');
    assert.equal(meshWorkspace.checkpoint.materialState.removedVoxels, awaitingMesh.cut.removedVoxels);
    assert.deepEqual(meshWorkspace.checkpoint.position, expectedPosition, '断点刀尖应与这批材料的提交进度相符');
    await page.reload();
    await wait(page, () => window.studio?.state.loaded);
    await importThroughUi(page, meshPayload, 'lifecycle-mesh.bo-cnc.json');
    const restoredMesh = await snapshot(page);
    assert.equal(restoredMesh.digest, awaitingMesh.digest);
    assert.equal(restoredMesh.cut.displayedRemovedVoxels, awaitingMesh.cut.removedVoxels);
    assert.equal(restoredMesh.progress, awaitingMesh.cut.cutProgress);
    assert.deepEqual(restoredMesh.position, expectedPosition);
    proof.cases.meshCheckpoint = { bytes: meshPayload.length, awaitingMesh, restored: restoredMesh };
    console.log('PASS 保存时提交尚未生成显示网格的已完成切口，恢复实体与进度相符');

    // 用同一工件触发第二段去料，扣留计算结果后按通道复位。
    await page.reload();
    await wait(page, () => window.studio?.state.loaded);
    await importThroughUi(page, payload, 'lifecycle-reset.bo-cnc.json');
    await prepare(page, true);
    await wait(page, () => studio.scene.inspectMaterialRemoval().gpuAvailable);
    await holdGpuResponse(page);
    await press(page, '#cnc-cycle-start');
    await awaitGpuResponse(page);
    const beforeReset = await snapshot(page);
    await press(page, '#cnc-cycle-reset');
    const reset = await snapshot(page);
    assert.equal(reset.running, false);
    assert.equal(reset.executionPrepared, false);
    assert.equal(reset.spindle, false);
    sameCommitted(reset, beforeReset);
    await releaseGpuResponse(page);
    await page.waitForTimeout(180);
    const resetAfterDelivery = await snapshot(page);
    sameCommitted(resetAfterDelivery, reset);
    assert.equal(resetAfterDelivery.cut.gpuPending, false);
    assert.equal(resetAfterDelivery.cut.gpuBatches, reset.cut.gpuBatches);
    proof.cases.reset = { beforeReset, reset, resetAfterDelivery };
    console.log('PASS 通道复位保留刀位及材料，迟到的 CUDA 结果被丢弃');
    assert.deepEqual(proof.errors, []);
    proof.pass = true;
  } catch (error) {
    proof.pass = false;
    proof.failure = error.stack;
    proof.failureState = await page?.evaluate(() => {
      if (!window.studio) return null;
      const { scene, state } = studio;
      return { name: state.name, running: state.running, progress: state.progress, alarm: state.alarm,
        mountedTool: scene.mountedTool, readiness: [state.machinePower, state.servoReady, state.resetRequired],
        material: scene.inspectMaterialRemoval(), toast: document.querySelector('#toast')?.textContent };
    }).catch(() => null);
    throw error;
  } finally {
    await fs.writeFile(reportPath, JSON.stringify(proof, null, 2), 'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
