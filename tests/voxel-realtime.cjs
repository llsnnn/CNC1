// 日期：2026-11-19；执行者：Codex。真实粗加工入口回放，采样去料、网格和帧间隔。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('./operate-actions.cjs');
const root = path.resolve(__dirname, '..');
const output = process.env.BO_VOXEL_REPORT || 'voxel-realtime';
const software = process.env.BO_SOFTWARE_WEBGL === '1';
const isolated = process.env.BO_VOXEL_ISOLATED === '1';
const backend = process.env.BO_VOXEL_BACKEND || 'auto';

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: software ? ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] : [] });
  const proof = { date: new Date().toISOString(), errors: [], consoleErrors: [], software, isolated, output, backend };
  try {
    const page = await browser.newPage({ viewport: isolated ? { width: 1100, height: 760 } : { width: 1320, height: 860 } });
    page.setDefaultTimeout(45000);
    page.on('pageerror', error => proof.errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') proof.consoleErrors.push(message.text());
    });
    if (backend === 'cpu') {
      await page.route('**/api/voxel-gpu', route => route.fulfill({ json: { available: false, reason: 'CPU 对照' } }));
    }
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8822/');
    await page.waitForFunction(() => window.studio?.state.loaded, undefined, { polling: 100 });
    await page.evaluate(async()=>{
      const response=await fetch('./demo/DMU75_IMPELLER_ROUGH_SIM.bo-cnc.json');
      if(!response.ok) throw new Error(`叶轮工作区读取失败：${response.status}`);
      const result=await studio.applyWorkspace(await response.json());
      if(!result?.loaded) throw new Error('叶轮工作区未载入');
    });
    await page.waitForFunction(() => studio.state.loaded && studio.state.name === 'DMU75_IMPELLER_ROUGH_SIM.MPF' && !studio.state.modelLoading);
    await page.waitForFunction(() => studio.scene.inspectMaterialRemoval().dirtyChunks === 0, undefined, { timeout: 120000 });
    const requestedResolution = Number(process.env.BO_VOXEL_RESOLUTION);
    if (Number.isFinite(requestedResolution) && requestedResolution >= .5 && requestedResolution <= 4) {
      await page.locator('[data-open=workpiece]').click();
      await page.locator('#voxel-resolution').fill(String(requestedResolution));
      await page.locator('#stock-form button[type=submit]').click();
      await page.waitForFunction(() => studio.scene.voxelBaselineReady, undefined, { timeout: 120000 });
      await page.waitForFunction(() => !document.querySelector('#drawer')?.open);
    }
    proof.initial = await page.evaluate(() => {
      const { scene, state } = studio;
      const gl = scene.renderer.getContext();
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        issue: state.issue, dimensions: scene.stockDimensions, points: state.points.length,
        webGL: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        shadows: scene.renderer.shadowMap.enabled, viewport: [innerWidth, innerHeight],
        stock: scene.inspectMaterialRemoval(), stockTriangles: scene.voxelGroup.children.reduce((a, m) => a + m.geometry.index.count / 3, 0),
      };
    });
    assert.equal(proof.initial.issue, null);
    assert.equal(proof.initial.stock.removedVoxels, 0);
    assert.equal(proof.initial.stock.shape, 'impeller-preform');
    if (backend === 'cuda') assert.equal(proof.initial.stock.voxelResolutionMm, .5);
    console.log('工作区载入', proof.initial.webGL, proof.initial.points, proof.initial.stockTriangles);
    if (isolated) await page.evaluate(() => {
      const { scene } = studio;
      scene.renderer.shadowMap.enabled = false;
      scene.renderer.setPixelRatio(.7);
      scene.setMachineMode('hidden');
      scene.path.visible = false;
      scene.invalidate();
    });
    await page.locator('[data-page=cnc]').click();
    for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await page.locator('#' + id).click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    await page.locator('#close-drawer').click();
    await page.evaluate(() => {
      const { scene, state } = studio;
      const metrics = window.voxelReplayMetrics = {
        frames: [], cuts: [], renders: [], meshes: [], longTasks: [],
        initialMeshHashes: {}, drawnMeshHashes: {},
      };
      const hashMesh = mesh => {
        let hash = 2166136261;
        const mix = value => { hash = Math.imul(hash ^ value, 16777619); };
        for (const character of mesh.name) mix(character.charCodeAt(0));
        const geometry = mesh.geometry;
        for (const value of geometry.getAttribute('position').array) mix(Math.round(value * 10000));
        for (const value of geometry.index?.array || []) mix(value);
        return (hash >>> 0).toString(16);
      };
      const attachStockRenderHooks = () => {
        for (const mesh of scene.voxelMeshes.values()) {
          if (mesh.userData.voxelTestGeometry !== mesh.geometry) {
            mesh.userData.voxelTestGeometry = mesh.geometry;
            mesh.userData.voxelTestHash = hashMesh(mesh);
          }
          if (mesh.userData.voxelTestHook) continue;
          mesh.userData.voxelTestHook = true;
          const original = mesh.onAfterRender;
          mesh.onAfterRender = function (...args) {
            original?.apply(this, args);
            metrics.drawnMeshHashes[this.name] = this.userData.voxelTestHash;
          };
        }
      };
      for (const mesh of scene.voxelMeshes.values()) metrics.initialMeshHashes[mesh.name] = hashMesh(mesh);
      attachStockRenderHooks();
      const rebuildStock = scene.rebuildVoxelStock;
      scene.rebuildVoxelStock = function (...args) {
        const result = rebuildStock.apply(this, args);
        attachStockRenderHooks();
        return result;
      };
      if (PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
        window.voxelLongTaskObserver = new PerformanceObserver(list => {
          for (const entry of list.getEntries()) metrics.longTasks.push({
            startTime: entry.startTime, duration: entry.duration, name: entry.name,
            attribution: entry.attribution?.map(item => ({ name: item.name, containerType: item.containerType,
              containerName: item.containerName, containerId: item.containerId })) || [],
          });
        });
        window.voxelLongTaskObserver.observe({ type: 'longtask', buffered: true });
      }
      const frame = scene.onFrame;
      scene.onFrame = time => {
        const before = performance.now();
        frame(time);
        const running = state.running;
        let tipError = 0;
        if (running && scene.voxelMode && !scene.isToolChanging()) {
          const cursor = scene.voxelDisplayedProgress * (state.points.length - 1);
          const start = state.points[Math.floor(cursor)].p;
          const end = state.points[Math.ceil(cursor)].p;
          const t = cursor - Math.floor(cursor);
          tipError = Math.max(...scene.currentPoint.map((value, axis) =>
            Math.abs(value - (start[axis] + (end[axis] - start[axis]) * t))));
        }
        metrics.frames.push({ time, js: performance.now() - before, running, progress: state.progress, tipError });
      };
      const wrap = (name, sample) => {
        const original = scene[name];
        if (!original) return;
        scene[name] = function (...args) {
          const before = performance.now();
          const result = original.apply(this, args);
          sample(performance.now() - before, result);
          return result;
        };
      };
      wrap('updateMaterialRemoval', (ms, result) => {
        metrics.cuts.push({ ms, running: state.running, elapsed: state.elapsed, rendered: scene.renderer.info.render.frame,
          ...scene.inspectMaterialRemoval() });
      });
      wrap('rebuildVoxelStock', ms => {
        metrics.meshes.push({ ms, time: performance.now(), running: state.running, chunks: scene.voxelGroup?.children.length,
          triangles: scene.voxelGroup?.children.reduce((sum, m) => sum + m.geometry.index.count / 3, 0) });
      });
      wrap('render', ms => {
        const { frame, triangles, lines, calls } = scene.renderer.info.render;
        metrics.renders.push({ time: performance.now(), ms, frame, triangles, lines, calls, running: state.running });
      });
    });
    await page.locator('#play').click();
    await page.waitForFunction(() => studio.state.running || studio.state.alarm);
    assert.equal(await page.evaluate(() => studio.state.alarm), '');
    console.log('粗加工启动');
    try {
      await page.waitForFunction(() => {
        const { scene } = studio;
        const stats = scene.inspectMaterialRemoval();
        if (stats.removedVoxels <= 2500 || stats.meshPending !== 0 ||
            stats.displayedRemovedVoxels !== stats.removedVoxels) return false;
        const hashMesh = mesh => {
          let hash = 2166136261;
          const mix = value => { hash = Math.imul(hash ^ value, 16777619); };
          for (const character of mesh.name) mix(character.charCodeAt(0));
          for (const value of mesh.geometry.getAttribute('position').array) mix(Math.round(value * 10000));
          for (const value of mesh.geometry.index?.array || []) mix(value);
          return (hash >>> 0).toString(16);
        };
        const drawn = [...scene.voxelMeshes.values()].some(mesh => {
          const hash = hashMesh(mesh);
          return window.voxelReplayMetrics.initialMeshHashes[mesh.name] !== hash &&
            window.voxelReplayMetrics.drawnMeshHashes[mesh.name] === hash;
        });
        if (drawn) window.voxelReplayMetrics.syncedCut = stats;
        return drawn;
      }, undefined,
        { timeout: Number(process.env.BO_VOXEL_CUT_TIMEOUT_MS || 45000) });
    } catch (error) {
      proof.timeout = await page.evaluate(() => ({
        running: studio.state.running, alarm: studio.state.alarm, elapsed: studio.state.elapsed,
        progress: studio.state.progress, frames: window.voxelReplayMetrics.frames.length,
        renders: window.voxelReplayMetrics.renders.slice(-5), cut: studio.scene.inspectMaterialRemoval(),
      }));
      console.log('粗加工未达到取样体积', JSON.stringify(proof.timeout));
      throw error;
    }
    proof.visualCut = await page.evaluate(() => {
      const { scene } = studio;
      const metrics = window.voxelReplayMetrics;
      const hashMesh = mesh => {
        let hash = 2166136261;
        const mix = value => { hash = Math.imul(hash ^ value, 16777619); };
        for (const character of mesh.name) mix(character.charCodeAt(0));
        for (const value of mesh.geometry.getAttribute('position').array) mix(Math.round(value * 10000));
        for (const value of mesh.geometry.index?.array || []) mix(value);
        return (hash >>> 0).toString(16);
      };
      let changedChunks = 0, drawnChangedChunks = 0, opaqueCutChunks = 0;
      for (const mesh of scene.voxelMeshes.values()) {
        const signature = hashMesh(mesh);
        if (metrics.initialMeshHashes[mesh.name] === signature) continue;
        changedChunks++;
        if (metrics.drawnMeshHashes[mesh.name] === signature) drawnChangedChunks++;
        if (mesh.material.vertexColors && !mesh.material.transparent && mesh.material.opacity === 1 &&
            mesh.geometry.getAttribute('color')?.array.some(value => value < .99)) opaqueCutChunks++;
      }
      const stats = metrics.syncedCut;
      return {
        changedChunks, drawnChangedChunks, opaqueCutChunks,
        meshPending: stats.meshPending,
        removedVoxels: stats.removedVoxels,
        displayedRemovedVoxels: stats.displayedRemovedVoxels,
        renderedFrame: scene.renderer.info.render.frame,
      };
    });
    assert.ok(proof.visualCut.changedChunks > 0, '切削后应产生与毛坯不同的实际表面网格');
    assert.ok(proof.visualCut.drawnChangedChunks > 0, '变更后的体素网格必须实际提交给 Three.js 渲染');
    assert.ok(proof.visualCut.opaqueCutChunks > 0, '新切削面必须带有区别于毛坯的颜色并保持不透明');
    assert.equal(proof.visualCut.meshPending, 0);
    assert.equal(proof.visualCut.displayedRemovedVoxels, proof.visualCut.removedVoxels);
    const beforePause = await page.evaluate(() => {
      const { scene, state } = studio;
      return { running: state.running, progress: state.progress, stats: scene.inspectMaterialRemoval() };
    });
    assert.equal(beforePause.running, true);
    await page.locator('#play').click();
    const afterPause = await page.evaluate(() => ({
      running: studio.state.running, progress: studio.state.progress, stats: studio.scene.inspectMaterialRemoval(),
    }));
    await page.waitForFunction(() => {
      const stats = studio.scene.inspectMaterialRemoval();
      return stats.pendingSegments === 0 && stats.dirtyChunks === 0 && stats.meshPending === 0 &&
        stats.displayedRemovedVoxels === stats.removedVoxels;
    }, undefined, { timeout: 120000 });
    proof.pause = { before: beforePause, after: afterPause };
    assert.equal(afterPause.running, false);
    proof.pause.settled = await page.evaluate(() => studio.scene.inspectMaterialRemoval());
    assert.equal(proof.pause.settled.pendingSegments, 0);
    assert.equal(proof.pause.settled.dirtyChunks, 0);
    assert.equal(proof.pause.settled.meshPending, 0);
    assert.equal(proof.pause.settled.displayedRemovedVoxels, proof.pause.settled.removedVoxels);
    proof.replay = await page.evaluate(() => {
      const { frames, cuts, renders, meshes, longTasks } = window.voxelReplayMetrics;
      const active = x => x.running;
      const stats = values => {
        const ordered = values.slice().sort((a, b) => a - b);
        const at = p => ordered[Math.max(0, Math.ceil(p * ordered.length) - 1)] ?? 0;
        return { samples: ordered.length, p50: at(.5), p95: at(.95), max: at(1) };
      };
      const cutting = cuts.filter(active);
      const changes = cutting.filter((x, index) => x.removedVoxels > (cutting[index - 1]?.removedVoxels || 0));
      const gaps = list => list.slice(1).map((x, index) => x.time - list[index].time);
      const activeFrames = frames.filter(active);
      const intervals = gaps(activeFrames);
      const longestGapIndex = intervals.indexOf(Math.max(...intervals));
      return {
        frameIntervalMs: stats(intervals), frameCpuMs: stats(activeFrames.map(x => x.js)),
        renderMs: stats(renders.filter(active).map(x => x.ms)), renderIntervalMs: stats(gaps(renders.filter(active))),
        cutMs: stats(cutting.map(x => x.ms)), meshMs: stats(meshes.filter(active).map(x => x.ms)),
        longestGap: { ms: intervals[longestGapIndex], before: activeFrames[longestGapIndex], after: activeFrames[longestGapIndex + 1] },
        longTasks,
        peakPendingSegments: Math.max(0, ...cutting.map(x => x.pendingSegments ?? 0)),
        maxTipErrorMm: Math.max(0, ...activeFrames.map(x => x.tipError)),
        peakDirtyChunks: Math.max(0, ...cutting.map(x => x.dirtyChunks)),
        changes, firstMesh: meshes.find(active), lastMesh: meshes.filter(active).at(-1),
        sampleRender: renders.filter(active).at(-1),
      };
    });
    assert.ok(proof.replay.changes.length > 2, '应在多帧中连续去料');
    assert.ok(proof.replay.maxTipErrorMm < 1e-7, '运行中的动画刀尖必须与已提交表面使用同一进度');
    assert.ok(new Set(proof.replay.changes.map(x => x.rendered)).size > 2, '去料不能只在暂停或最后一帧出现');
    await page.evaluate(async () => {
      const { scene } = studio;
      const { Box3, Vector3 } = await import('three');
      scene.setMachineMode('hidden');
      scene.path.visible = false;
      const bounds = new Box3().setFromObject(scene.stock);
      const center = bounds.getCenter(new Vector3());
      scene.controls.target.copy(center);
      scene.camera.position.copy(center).add(new Vector3(360, 470, 440));
      scene.controls.update();
      scene.invalidate();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await page.screenshot({ path: path.join(root, 'screenshots', output + '.png') });

    const seek = async value => {
      const request = await page.evaluate(value => {
        const slider = document.querySelector('#timeline');
        slider.value = String(value);
        const time = performance.now();
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        const syncMs = performance.now() - time;
        return { syncMs, time, progress: studio.state.progress, immediate: studio.scene.inspectMaterialRemoval() };
      }, value);
      await page.waitForFunction(() => {
        const s = studio.scene.inspectMaterialRemoval();
        return Math.abs(s.cutProgress - studio.state.progress) < 1e-7 && !s.dirtyChunks &&
          !s.pendingSegments && !s.meshPending && s.displayedRemovedVoxels === s.removedVoxels;
      });
      return page.evaluate(request => ({ ...request, wallMs: performance.now() - request.time,
        settled: studio.scene.inspectMaterialRemoval() }), request);
    };
    proof.seek = { rewind: await seek(0) };
    assert.equal(proof.seek.rewind.settled.removedVoxels, 0);
    assert.ok(proof.seek.rewind.syncMs < 100, '时间轴回退的事件处理应保持非阻塞');
    proof.seek.forward = await seek(2);
    assert.ok(proof.seek.forward.settled.removedVoxels > 0);
    if (backend === 'cuda') assert.ok(proof.seek.forward.settled.gpuBatches > 0, '积累到较大批次时应由桌面 CUDA 服务实际执行切削');
    assert.equal(proof.seek.rewind.settled.displayedRemovedVoxels, proof.seek.rewind.settled.removedVoxels);
    assert.equal(proof.seek.forward.settled.displayedRemovedVoxels, proof.seek.forward.settled.removedVoxels);
    assert.ok(proof.seek.forward.syncMs < 100, '时间轴前跳的事件处理应保持非阻塞');
    if (backend === 'cuda') {
      const occupancy = () => page.evaluate(async () => {
        const { voxelStock } = studio.scene;
        const chunks = [...voxelStock.chunks.entries()].sort(([a], [b]) => a.localeCompare(b));
        const bytes = new Uint8Array(chunks.length * voxelStock.chunkSize ** 3);
        chunks.forEach(([, chunk], index) => bytes.set(chunk.data, index * chunk.data.length));
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        return { keys: chunks.map(([key]) => key), hash: [...hash].join(',') };
      });
      const gpuStock = await occupancy();
      let rejected = 0;
      await page.route('**/api/voxel-gpu', route => {
        if (route.request().method() !== 'POST') return route.continue();
        rejected++;
        return route.fulfill({ status: 503 });
      });
      await seek(0);
      const fallback = await seek(2);
      assert.equal(rejected, 1, '同一故障应切回 CPU，避免重复派发');
      assert.equal(fallback.settled.gpuAvailable, false);
      assert.match(fallback.settled.gpuError, /503/);
      assert.deepEqual(await occupancy(), gpuStock, 'GPU 故障恢复后，剩余材料的逐块占用与 GPU 一致');
      proof.fallback = { rejected, settled: fallback.settled, matchingOccupancy: true };
    }
    assert.ok(proof.replay.peakPendingSegments <= 25, '运动领先材料游标不应超过 24 段');
    assert.deepEqual(proof.errors, []);
    console.log(JSON.stringify({
      webGL: proof.initial.webGL, stockTriangles: proof.initial.stockTriangles, cutFrames: proof.replay.changes.length,
      frameIntervalMs: proof.replay.frameIntervalMs, cutMs: proof.replay.cutMs, meshMs: proof.replay.meshMs,
      renderMs: proof.replay.renderMs, longestGap: proof.replay.longestGap, longTasks: proof.replay.longTasks,
      sampleRender: proof.replay.sampleRender,
      peakPendingSegments: proof.replay.peakPendingSegments, peakDirtyChunks: proof.replay.peakDirtyChunks,
      pause: proof.pause.after.stats, seek: proof.seek,
    }));
  } finally {
    fs.writeFileSync(path.join(root, '.codex', output + '-report.json'), JSON.stringify(proof, null, 2));
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
