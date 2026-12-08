// 短程完整 AUTO 工况。各后端使用相同工作区、物理进给、刀具和发布判据。
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('../../tests/operate-actions.cjs');

const [, , output, repeatsArg, backendsArg, baselinePath] = process.argv;
const repeats = Number(repeatsArg);
const backends = backendsArg?.split(',') ?? ['B0', 'B1'];
const nativeBackends = { B2: 'native-cpu', B3: 'native-cuda' };
const traceComparison = process.env.BO_P01_TRACE_COMPARISON === '1';
const meshComparison = process.env.BO_P01_MESH_COMPARISON === '1';
const baseline = baselinePath ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : null;
const program = [
  '%_N_NATIVE_HPC_P01_MPF', 'G17 G90 G94 G710 G54 TRAFOOF',
  'G0 X-35 Y-15 Z12 A0 C0', 'S2000 M3', 'G1 Z-12 F3000',
  'G1 X35 F6000', 'G1 Y15', 'G1 X-35', 'G1 X35',
  'G0 Z60', 'M5', 'M30',
].join('\n');
const workspace = {
  format: 'bo-cnc-workspace', version: 4, system: 'five-axis',
  program: { name: 'NATIVE_HPC_P01.MPF', text: program },
  settings: { stock: [112, 96, 32], stockShape: 'box', voxelMode: 'sparse', voxelResolutionMm: .5,
    voxelChunkSize: 16, shadows: false },
  controller: { setupTool: 1, workOffsets: { 54: [0, 0, 0] }, tools: {
    1: { name: 'H0 P01 平底刀', shape: 'flat', radius: 17, cuttingLength: 34, physicalLength: 0 },
  } },
};
const proof = {
  workload: 'P01-native-hpc-auto-short-v1', workspace, programSha256: createHash('sha256').update(program).digest('hex'),
  workspaceSha256: createHash('sha256').update(JSON.stringify(workspace)).digest('hex'),
  code: '真实 Edge AUTO 从 NC 准备到 M30 与最终可见材料发布；原有碰撞与显示开启',
  repeats, backends, baselinePath, traceComparison, runs: [], pass: false,
};
if (baseline) {
  assert.equal(baseline.pass, true);
  assert.equal(baseline.workload, proof.workload);
  assert.equal(baseline.workspaceSha256, proof.workspaceSha256);
}

function checkCorrelation(trace, commits, material) {
  assert.equal(trace.schemaVersion, 1);
  assert.equal(trace.clock, 'browser.performance.now');
  assert.equal(trace.dropped, 0);
  for (const { startMs, endMs } of trace.spans) {
    assert.ok(Number.isFinite(startMs) && startMs <= endMs);
  }
  const stages = key => trace.spans.filter(span => span.stage === key);
  const requests = stages('request').filter(span => span.method === 'POST');
  const mirror = stages('apply-mirror');
  const validation = stages('validate-mirror');
  const pose = stages('encode-poses');
  assert.deepEqual([requests.length, mirror.length, validation.length, pose.length], Array(4).fill(commits.length));
  for (let i = 0; i < commits.length; i++) {
    const request = requests[i], receipt = commits[i].result;
    for (const key of ['stockId', 'runId', 'jobId', 'sequence', 'stockVersionBefore', 'version']) {
      assert.equal(request[key], receipt[key]);
      assert.equal(validation[i][key], receipt[key]);
      assert.equal(mirror[i][key], receipt[key]);
      if (key !== 'version') assert.equal(pose[i][key], receipt[key]);
    }
    assert.ok(pose[i].endMs <= request.fetchStartMs && request.fetchStartMs <= request.headersMs &&
      request.headersMs <= request.bodyEndMs && request.bodyEndMs <= validation[i].startMs &&
      validation[i].endMs <= mirror[i].startMs);
    assert.equal(request.requestBytes, commits[i].requestBytes);
    assert.equal(request.responseBytes, commits[i].responseBytes);
    assert.match(request.serverTiming, /\bserviceToHeaders;dur=\d/);
  }
  const published = stages('publish').findLast(span => span.displayedProgress === 1);
  const drawn = stages('render-submit').find(span => span.displayedProgress === 1 && span.startMs >= published?.startMs);
  const jobs = new Set(requests.map(row => row.jobId));
  assert.equal(published?.version, material.nativeStockVersion);
  assert.equal(drawn?.jobId, published.jobId);
  assert.equal(stages('collision').length, 10);
  assert.ok(stages('collision').some(row => row.jobId && jobs.has(row.jobId)));
  assert.ok(stages('mesh').some(row => row.processed > 0 && jobs.has(row.jobId)));
  assert.ok(stages('frame-clock').some(row => row.disposition === 'blocked' && row.blockedBy === 'mesh-backlog'));
  assert.ok(stages('frame-clock').some(row => row.disposition === 'advance' && row.consumedTickMs > 0));
  assert.ok(stages('encode-no-submit').some(row => row.reason === 'no-cut-sweep'));
}

async function offlineDisplaySample(page, mode) {
  const result = await page.evaluate(async displayMode => {
    const { scene, state } = studio;
    const { interpolateDmg75Pose } = await import('/dmg75-kinematics.js');
    const points = state.points;
    const n = points.length - 1;
    if (!n || !scene.voxelGpu?.native || state.running) throw new Error('offline fixture not ready');
    const oldFrame = scene.onFrame;
    const rebuild = scene.rebuildVoxelStock;
    const meshPending = scene.voxelMeshPending;
    const fetchReal = window.fetch.bind(window);
    const material = () => scene.inspectMaterialRemoval();
    const coll = [], receipt = [], currentMeshes = [];
    let rebuilt = 0, rendered = 0, meshMs = 0, renderMs = 0, collisionMs = 0;
    const draw = () => {
      const start = performance.now();
      scene.render();
      renderMs += performance.now() - start;
      rendered++;
    };
    // 离线夹具驱动固定运动窗；常规 AUTO 仍由应用原来的帧回调推进。
    scene.onFrame = () => {};
    try {
      scene.updateMaterialRemoval(points, 0, 1);
      scene.flushMaterialDisplay();
      const finalOnly = displayMode === 'final-only';
      const measuredMesh = function (...args) {
        const start = performance.now();
        const count = rebuild.apply(this, args);
        meshMs += performance.now() - start;
        rebuilt += count ?? 0;
        return count;
      };
      scene.rebuildVoxelStock = finalOnly ? () => 0 : measuredMesh;
      if (finalOnly) scene.voxelMeshPending = () => 0;
      window.fetch = async (resource, options) => {
        const response = await fetchReal(resource, options);
        if (options?.method === 'POST' && String(resource).includes('/api/native-voxel/v1/stocks/')) {
          const meta = JSON.parse(response.headers.get('X-BO-Native') ?? 'null');
          const payload = response.clone().arrayBuffer();
          if (response.status !== 200 || !meta) throw new Error('native offline transaction failed');
          // Response cloning and hashing are applied to both policies; hashing is after the clock.
          receipt.push({ version: meta.version, removed: meta.removed, remaining: meta.remaining,
            requestBytes: options.body.byteLength, payload });
        }
        return response;
      };
      const wait = () => new Promise(resolve => setTimeout(resolve, 0));
      const start = performance.now();
      for (let i = 0; i < n; i++) {
        const collisionStart = performance.now();
        const contact = scene.inspectNonCuttingToolSweep(points[i], points[i + 1], {
          interpolatePose: interpolateDmg75Pose, cutting: true,
        });
        collisionMs += performance.now() - collisionStart;
        coll.push({ status: contact.status, version: material().nativeStockVersion,
          removed: material().removedVoxels });
        if (contact.status !== 'clear') throw new Error(`P01 collision at ${i}: ${contact.status}`);
        for (let part = 1; part <= 8; part++) {
          const target = (i + part / 8) / n;
          const deletedBefore = material().removedVoxels;
          scene.updateMaterialRemoval(points, target, 1, { realtime: true });
          const deadline = performance.now() + 10000;
          while (material().gpuPending) {
            if (performance.now() > deadline) throw new Error('offline GPU timeout');
            await wait();
          }
          if (Math.abs(scene.cutProgress - target) > 1e-8 || !material().gpuAvailable) {
            throw new Error(`offline target not committed: ${target} / ${scene.cutProgress}`);
          }
          if (!finalOnly) {
            scene.flushMaterialDisplay();
            if (material().removedVoxels !== deletedBefore) {
              draw();
              currentMeshes.push(material().displayedRemovedVoxels);
            }
          }
        }
      }
      scene.voxelMeshPending = meshPending;
      scene.rebuildVoxelStock = measuredMesh;
      scene.flushMaterialDisplay();
      draw();
      const wallMs = performance.now() - start;
      const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        v => v.toString(16).padStart(2, '0')).join('');
      const chunks = [...scene.voxelStock.chunks.entries()].sort(([a], [b]) => a.localeCompare(b));
      const bytes = new Uint8Array(chunks.length * scene.voxelStock.chunkSize ** 3);
      chunks.forEach(([, chunk], index) => bytes.set(chunk.data, index * chunk.data.length));
      const delta = await Promise.all(receipt.map(async ({ payload, ...row }) => ({ ...row, sha256: await hash(await payload) })));
      const final = material();
      return { mode: displayMode, wallMs, collisionMs, meshMs, renderMs, rebuilt, rendered,
        coll, delta, currentMeshes, occupancySha256: await hash(bytes), chunkKeys: chunks.map(([key]) => key),
        removed: final.removedVoxels, displayedRemoved: final.displayedRemovedVoxels, progress: final.displayedProgress,
        gpuBatches: final.gpuBatches, meshPending: final.meshPending,
        triangles: scene.voxelGroup.children.reduce((sum, mesh) => sum + mesh.geometry.index.count / 3, 0) };
    } finally {
      window.fetch = fetchReal;
      scene.onFrame = oldFrame;
      scene.rebuildVoxelStock = rebuild;
      scene.voxelMeshPending = meshPending;
    }
  }, mode);
  assert.equal(result.removed, result.displayedRemoved);
  assert.equal(result.progress, 1);
  assert.equal(result.meshPending, 0);
  assert.ok(result.gpuBatches > 0 && result.gpuBatches === result.delta.length);
  assert.equal(result.coll.length, 10);
  assert.deepEqual(result.chunkKeys, baseline.runs[0].chunkKeys);
  assert.equal(result.occupancySha256, baseline.runs[0].occupancySha256);
  assert.equal(result.triangles, 312416);
  return result;
}

async function sample(context, backend, traceOn = false, displayMode = null) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (backend === 'B0') {
    await page.addInitScript(() => {
      const fetchReal = window.fetch.bind(window);
      window.fetch = (resource, options) => {
        if (String(resource).endsWith('/api/voxel-gpu')) {
          return Promise.resolve(new Response(JSON.stringify({ available: false, reason: 'B0' }), {
            headers: { 'content-type': 'application/json' },
          }));
        }
        return fetchReal(resource, options);
      };
    });
  }
  try {
    const url = new URL(process.env.BO_CNC_URL);
    const native = nativeBackends[backend];
    if (native) url.searchParams.set('voxelBackend', native);
    if (traceOn) url.searchParams.set('hpcTrace', '1');
    await page.goto(url.href);
    await page.waitForFunction(() => window.studio?.state.loaded);
    const prep = await page.evaluate(async input => {
      const start = performance.now();
      const result = await studio.applyWorkspace(input);
      return { result, start, loadMs: performance.now() - start, issue: studio.state.issue };
    }, workspace);
    assert.equal(prep.result.loaded, true, JSON.stringify(prep.result));
    assert.equal(prep.issue, null);
    await page.waitForFunction(() => studio.scene.voxelBaselineReady && !studio.scene.inspectMaterialRemoval().meshPending);
    const initializationMs = await page.evaluate(start => performance.now() - start, prep.start);
    await page.locator('[data-page=cnc]').click();
    for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await page.locator('#' + id).click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    await page.locator('#close-drawer').click();
    if (backend === 'B1' || native) {
      await page.waitForFunction(expected => {
        const material = studio.scene.inspectMaterialRemoval();
        return material.gpuAvailable && (!expected || material.materialBackend === expected);
      }, native);
    }
    if (displayMode) {
      const offline = await offlineDisplaySample(page, displayMode);
      assert.deepEqual(errors, []);
      proof.runs.push(offline);
      fs.writeFileSync(output, JSON.stringify(proof, null, 2));
      console.log('offline', displayMode, offline.wallMs, offline.meshMs, offline.rebuilt, offline.rendered, offline.gpuBatches);
      return;
    }

    await page.evaluate(() => {
      const { scene, state } = studio;
      const data = window.h0Times = { collision: [], cut: [], mesh: [], render: [], submit: [], gpu: [], native: [],
        peakPendingSegments: 0, peakDirtyChunks: 0 };
      for (const [key, method] of Object.entries({ collision: 'inspectNonCuttingToolSweep',
        cut: 'updateMaterialRemoval', mesh: 'rebuildVoxelStock' })) {
        const methodReal = scene[method];
        scene[method] = function (...args) {
          const start = performance.now();
          try { return methodReal.apply(this, args); }
          finally { data[key].push(performance.now() - start); }
        };
      }
      const renderReal = scene.render;
      scene.render = function (...args) {
        const start = performance.now();
        const result = renderReal.apply(this, args);
        const end = performance.now();
        data.render.push(end - start);
        const s = scene.inspectMaterialRemoval();
        data.drawnFinal = s.displayedProgress >= 1 && s.displayedRemovedVoxels === s.removedVoxels;
        if (data.finalMaterialReady && data.drawnFinal && !data.done) data.done = end;
        return result;
      };
      const stock = scene.voxelStock;
      const submitReal = stock.applyRemovalMasks;
      stock.applyRemovalMasks = function (...args) {
        const start = performance.now();
        try { return submitReal.apply(this, args); }
        finally { data.submit.push(performance.now() - start); }
      };
      const fetchReal = window.fetch.bind(window);
      window.fetch = async (resource, options) => {
        const url = String(resource), method = options?.method;
        const native = url.includes('/api/native-voxel/v1/stocks/');
        if (!native && (!url.endsWith('/api/voxel-gpu') || method !== 'POST')) return fetchReal(resource, options);
        const start = performance.now();
        const requestBytes = options.body?.byteLength ?? 0;
        const response = await fetchReal(resource, options);
        const timing = { requestBytes, wallToResponseHeadersMs: performance.now() - start, status: response.status };
        if (native) {
          timing.method = method;
          timing.responseBytes = Number(response.headers.get('content-length'));
          if (method === 'POST') timing.result = JSON.parse(response.headers.get('X-BO-Native') || 'null');
          data.native.push(timing);
        } else data.gpu.push(timing);
        return response;
      };
      const frame = scene.onFrame;
      scene.onFrame = time => {
        frame(time);
        if (!data.start) return;
        const s = scene.inspectMaterialRemoval();
        data.peakPendingSegments = Math.max(data.peakPendingSegments, s.pendingSegments);
        data.peakDirtyChunks = Math.max(data.peakDirtyChunks, s.dirtyChunks);
        if (state.progress >= 1 && !data.drainStart) data.drainStart = performance.now();
        if (state.progress >= 1 && !state.running && !s.gpuPending && !s.meshPending && !s.pendingSegments &&
            s.displayedProgress >= 1 && s.displayedRemovedVoxels === s.removedVoxels) {
          data.finalMaterialReady = true;
          if (data.drawnFinal && !data.done) data.done = performance.now();
        }
      };
      document.querySelector('#play').addEventListener('click', () => {
        data.start = performance.now();
        scene.voxelTrace?.begin();
      }, { once: true, capture: true });
    });

    await page.locator('#play').click();
    await page.waitForFunction(() => studio.state.alarm || window.h0Times.done, undefined, {
      timeout: Number(process.env.BO_P01_TIMEOUT_MS || 90000), polling: 30,
    });
    const result = await page.evaluate(async () => {
      const { scene, state } = studio;
      const times = window.h0Times;
      const timeLedgerS = state.points.slice(1).map(point => {
        const duration = Number.isFinite(point.duration) && point.duration > 0 ? point.duration : .03;
        return duration / (point.synchronizedSpindle ? state.spindleOverride / 100 : point.dwell ? 1
          : point.rapid ? state.rapidOverride / 100 : state.speed / 100);
      });
      const chunks = [...scene.voxelStock.chunks.entries()].sort(([a], [b]) => a.localeCompare(b));
      const bytes = new Uint8Array(chunks.length * scene.voxelStock.chunkSize ** 3);
      chunks.forEach(([, chunk], index) => bytes.set(chunk.data, index * chunk.data.length));
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const gl = scene.renderer.getContext();
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      return { alarm: state.alarm, progress: state.progress, elapsedS: state.elapsed,
        overrides: { rapid: state.rapidOverride, feed: state.speed, spindle: state.spindleOverride },
        webgl: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        model: scene.modelId, displayFrame: scene.renderer.info.render.frame,
        stockTriangles: scene.voxelGroup.children.reduce((sum, mesh) => sum + mesh.geometry.index.count / 3, 0),
        timeLedgerS, physicalS: timeLedgerS.reduce((sum, duration) => sum + duration, 0),
        material: scene.inspectMaterialRemoval(), chunkKeys: chunks.map(([key]) => key),
        hpcTrace: scene.voxelTrace?.snapshot() ?? null,
        occupancySha256: [...hash].map(byte => byte.toString(16).padStart(2, '0')).join(''), times,
        wallAutoThroughPublishMs: times.done - times.start, finalDrainMs: times.done - times.drainStart };
    });
    proof.runs.push({ backend, traceOn, initializationMs, ncAndWorkspaceLoadMs: prep.loadMs, errors, ...result });
    fs.writeFileSync(output, JSON.stringify(proof, null, 2));
    assert.equal(result.alarm, '');
    assert.equal(result.progress, 1);
    assert.equal(result.material.voxelResolutionMm, .5);
    assert.ok(result.material.removedVoxels > 0 && result.times.collision.length > 0);
    if (native) {
      assert.equal(result.material.materialBackend, native);
      const commits = result.times.native.filter(row => row.method === 'POST');
      assert.ok(commits.length > 0);
      assert.deepEqual(commits.map(row => row.status), Array(commits.length).fill(200));
      assert.equal(commits.at(-1).result.version, result.material.nativeStockVersion);
      assert.equal(commits.reduce((sum, row) => sum + Number(row.result.removed), 0), result.material.removedVoxels);
      if (traceOn) checkCorrelation(result.hpcTrace, commits, result.material);
    }
    if (!traceOn) assert.equal(result.hpcTrace, null);
    assert.deepEqual(errors, []);
    console.log(backend, traceComparison ? (traceOn ? 'trace-on' : 'trace-off') : '', result.physicalS, result.wallAutoThroughPublishMs, result.material.removedVoxels,
      result.material.gpuBatches, result.occupancySha256);
  } catch (error) {
    proof.failedRun = await page.evaluate(() => {
      const { scene, state } = studio;
      return { running: state.running, progress: state.progress, elapsed: state.elapsed, points: state.points.length,
        resumeProgress: state.resumeProgress, alarm: state.alarm, cutIndex: scene.cutIndex, cutT: scene.cutT,
        material: scene.inspectMaterialRemoval(), frames: window.h0Times?.render.length,
        hpcTrace: scene.voxelTrace?.snapshot() ?? null,
        draw: window.h0Times?.drawnFinal, materialReady: window.h0Times?.finalMaterialReady, native: window.h0Times?.native };
    }).catch(() => null);
    throw error;
  } finally {
    if (nativeBackends[backend] && !page.isClosed()) {
      // 测试进程复用服务，先等待本次上下文显式释放材料，再继续下一轮。
      await page.evaluate(async () => {
        const stockId = studio?.scene.inspectMaterialRemoval().nativeStockId;
        if (stockId) await fetch(`/api/native-voxel/v1/stocks/${stockId}`, { method: 'DELETE' });
      }).catch(() => {});
    }
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    for (let n = 0; n <= repeats; n++) {
      for (const backend of n % 2 === 0 ? backends : [...backends].reverse()) {
        const traceModes = traceComparison && nativeBackends[backend] ? (n % 2 ? [true, false] : [false, true]) : [false];
        const displayModes = meshComparison ? (n % 2 ? ['final-only', 'each-change'] : ['each-change', 'final-only']) : [null];
        for (const traceOn of traceModes) for (const displayMode of displayModes) {
          const context = await browser.newContext({ viewport: { width: 1320, height: 860 } });
          try { await sample(context, backend, traceOn, displayMode); }
          finally { await context.close(); }
        }
      }
    }
    const first = baseline?.runs[0] ?? proof.runs[0];
    if (meshComparison) {
      const witness = proof.runs[0];
      for (const run of proof.runs) {
        assert.deepEqual(run.delta, witness.delta);
        assert.deepEqual(run.coll, witness.coll);
        assert.equal(run.triangles, witness.triangles);
      }
    } else for (const run of proof.runs) {
      assert.deepEqual(run.timeLedgerS, first.timeLedgerS);
      assert.deepEqual(run.chunkKeys, first.chunkKeys);
      assert.equal(run.occupancySha256, first.occupancySha256);
      assert.equal(run.material.removedVoxels, first.material.removedVoxels);
      assert.equal(run.material.displayedRemovedVoxels, first.material.displayedRemovedVoxels);
    }
    proof.actualCudaRuns = proof.runs.filter(run => run.backend === 'B1' && run.material.gpuBatches > 0).length;
    proof.pass = true;
  } catch (error) {
    proof.failure = error.stack;
    throw error;
  } finally {
    fs.writeFileSync(output, JSON.stringify(proof, null, 2));
    await browser.close();
  }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
