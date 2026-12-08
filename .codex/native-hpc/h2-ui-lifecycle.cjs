// 真实 Edge 原生材料链路。故障注入仅限测试里的单个 HTTP 响应。
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('../../tests/operate-actions.cjs');

const [, , output, baselinePath, testMode] = process.argv;
const url = new URL(process.env.BO_CNC_URL);
url.searchParams.set('voxelBackend', 'native-cuda');
const wait = (page, condition, arg) => page.waitForFunction(condition, arg, { timeout: 60000, polling: 30 });
const report = { date: new Date().toISOString(), executor: 'Codex', backend: 'native-cuda', baselinePath,
  cases: {}, errors: [], pass: false };

async function open(browser) {
  const context = await browser.newContext({ viewport: { width: 1320, height: 860 }, acceptDownloads: true });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(url.href);
  await wait(page, () => window.studio?.state.loaded);
  return { context, page };
}

async function load(page, workspace) {
  const result = await page.evaluate(value => studio.applyWorkspace(value), workspace);
  assert.equal(result.loaded, true, JSON.stringify(result));
  await ready(page);
}

function ready(page) {
  return wait(page, () => {
    const { scene } = studio;
    const material = scene.inspectMaterialRemoval();
    return scene.voxelBaselineReady && material.materialBackend === 'native-cuda' && !material.meshPending;
  });
}

async function power(page) {
  await page.locator('[data-page=cnc]').click();
  for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await page.locator('#' + id).click();
  await referenceAxes(page);
  await page.locator('[data-mode=AUTO]').click();
  await page.locator('#close-drawer').click();
}

function snapshot(page) {
  return page.evaluate(async () => {
    const { state, scene } = studio;
    const material = scene.inspectMaterialRemoval();
    const chunks = [...scene.voxelStock.chunks.entries()].sort(([a], [b]) => a.localeCompare(b));
    const bytes = new Uint8Array(chunks.length * scene.voxelStock.chunkSize ** 3);
    chunks.forEach(([, chunk], index) => bytes.set(chunk.data, index * chunk.data.length));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const occupancy = [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
    return { material, occupancy, chunkKeys: chunks.map(([key]) => key), position: [...scene.currentPoint],
      progress: state.progress, elapsed: state.elapsed, running: state.running, spindle: state.spindleOn,
      collisionStop: state.collisionStop, collisionReport: state.collisionReport, alarm: state.alarm,
      controls: { machinePower: state.machinePower, servoReady: state.servoReady, mode: state.controlMode } };
  });
}

function assertSameMaterial(actual, expected) {
  for (const key of ['removedVoxels', 'materialVoxels', 'displayedRemovedVoxels', 'displayedProgress']) {
    assert.equal(actual.material[key], expected.material[key], key);
  }
  assert.equal(actual.occupancy, expected.occupancy);
  assert.deepEqual(actual.chunkKeys, expected.chunkKeys);
  assert.deepEqual(actual.position, expected.position);
}

async function save(page) {
  await page.locator('[data-page=project]').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#project-export').click()]);
  return fs.readFile(await download.path());
}

async function importFile(page, buffer) {
  const { program } = JSON.parse(buffer);
  await page.locator('#file-input').setInputFiles({ name: 'native-cut.bo-cnc.json', mimeType: 'application/json', buffer });
  await wait(page, name => studio.state.name === name && document.querySelector('#file-input').value === '', program.name);
  await ready(page);
}

async function complete(page) {
  await wait(page, () => {
    const { state, scene } = studio;
    const material = scene.inspectMaterialRemoval();
    return state.alarm || !state.running && state.progress >= 1 && material.displayedProgress >= 1 &&
      !material.gpuPending && !material.meshPending && material.displayedRemovedVoxels === material.removedVoxels;
  });
  const result = await snapshot(page);
  assert.equal(result.alarm, '');
  assert.equal(result.progress, 1);
  return result;
}

async function holdCommittedResponse(page) {
  await page.evaluate(() => {
    const fetchReal = window.fetch.bind(window);
    window.nativeHold = { actual: null, delivered: false };
    window.fetch = async (url, init) => {
      const response = await fetchReal(url, init);
      const hold = window.nativeHold;
      if (String(url).includes('/api/native-voxel/v1/stocks/') && init?.method === 'POST' && response.ok && !hold.actual) {
        const result = JSON.parse(response.headers.get('X-BO-Native'));
        const witness = studio.scene.inspectMaterialRemoval();
        if (witness.displayedRemovedVoxels > 0 && Number(result.removed) > 0) {
          hold.before = witness;
          hold.actual = result;
          await new Promise(resolve => { hold.release = resolve; });
          hold.delivered = true;
        }
      }
      return response;
    };
  });
}

async function recover(browser, workspace, baseline) {
  const first = await open(browser);
  let saved, paused;
  try {
    await load(first.page, workspace);
    await power(first.page);
    await holdCommittedResponse(first.page);
    await first.page.locator('#play').click();
    await wait(first.page, () => window.nativeHold?.actual);
    const before = await snapshot(first.page);
    await first.page.locator('#play').click();
    paused = await snapshot(first.page);
    assert.equal(paused.running, false);
    assertSameMaterial(paused, before);
    saved = await save(first.page);
    const checkpoint = JSON.parse(saved).checkpoint;
    assert.equal(checkpoint.progress, paused.material.displayedProgress);
    assert.equal(checkpoint.materialState.removedVoxels, paused.material.removedVoxels);
    const held = await first.page.evaluate(() => {
      const { actual, before, delivered, release } = window.nativeHold;
      release();
      return { actual, before, delivered };
    });
    assert.equal(held.delivered, false);
    assert.equal(held.actual.stockVersionBefore, held.before.nativeStockVersion);
    assert.equal(BigInt(held.actual.version), BigInt(held.actual.stockVersionBefore) + 1n);
    await wait(first.page, () => window.nativeHold.delivered);
    const after = await snapshot(first.page);
    assertSameMaterial(after, paused);
    assert.equal(after.material.gpuPending, false);
    assert.equal(after.material.nativeStockId, null);
    report.cases.stale = { before, paused, after, held, downloadBytes: saved.length };
  } finally {
    await first.context.close();
  }

  const next = await open(browser);
  try {
    await importFile(next.page, saved);
    const restored = await snapshot(next.page);
    assertSameMaterial(restored, paused);
    assert.equal(restored.progress, paused.material.displayedProgress);
    assert.equal(restored.running, false);
    assert.equal(restored.spindle, false);
    await next.page.evaluate(() => {
      const fetchReal = window.fetch.bind(window);
      window.nativeBusy = { rejected: null, retried: null };
      window.fetch = (url, init) => {
        const state = window.nativeBusy;
        if (String(url).includes('/api/native-voxel/v1/stocks/') && init?.method === 'POST') {
          const material = studio.scene.inspectMaterialRemoval();
          if (!state.rejected) {
            state.rejected = material;
            return Promise.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '0.5' } }));
          }
          state.retried ??= material;
        }
        return fetchReal(url, init);
      };
    });
    await next.page.locator('#play').click();
    const resumed = await complete(next.page);
    assert.equal(resumed.occupancy, baseline.occupancySha256);
    assert.deepEqual(resumed.chunkKeys, baseline.chunkKeys);
    assert.equal(resumed.material.removedVoxels, baseline.material.removedVoxels);
    assert.ok(resumed.material.gpuBatches > 0 && resumed.material.nativeStockVersion);
    const busy = await next.page.evaluate(() => window.nativeBusy);
    assert.ok(busy.rejected && busy.retried, JSON.stringify(busy));
    assert.ok(busy.retried.cutProgress > busy.rejected.cutProgress);
    assert.ok(busy.retried.removedVoxels > busy.rejected.removedVoxels);
    assert.notEqual(busy.retried.nativeStockId, busy.rejected.nativeStockId);
    report.cases.recovery = { restored, busy, resumed };
  } finally {
    await next.context.close();
  }
}

async function alarm(browser, workspace) {
  const work = structuredClone(workspace);
  work.program = { name: 'NATIVE_HPC_ALARM.MPF', text: [
    '%_N_NATIVE_HPC_ALARM_MPF', 'G17 G90 G94 G710 G54 TRAFOOF',
    'G0 X-20 Y-15 Z20 A0 C0', 'S2000 M3', 'G1 Z-2 F2400', 'G1 X-10 F3000',
    'G0 Z20', 'M5', 'G0 X0 Y0 Z20', 'G0 Z-10', 'M30',
  ].join('\n') };
  work.controller.tools[1] = { name: '报警验证刀具', shape: 'flat', radius: 2, cuttingLength: 5, physicalLength: 0 };
  const { context, page } = await open(browser);
  try {
    await load(page, work);
    await power(page);
    await page.evaluate(() => {
      const { scene } = studio;
      const original = scene.inspectNonCuttingToolSweep;
      window.nativeCollision = [];
      scene.inspectNonCuttingToolSweep = function (...args) {
        const before = this.inspectMaterialRemoval();
        const start = performance.now();
        const result = original.apply(this, args);
        window.nativeCollision.push({ cutProgress: before.cutProgress, renderedProgress: before.displayedProgress,
          removedVoxels: before.removedVoxels, nativeVersion: before.nativeStockVersion,
          durationMs: performance.now() - start, status: result.status });
        return result;
      };
    });
    await page.locator('#play').click();
    await wait(page, () => studio.state.collisionStop && !studio.state.running);
    const stopped = await snapshot(page);
    const queries = await page.evaluate(() => window.nativeCollision);
    const last = queries.at(-1);
    assert.match(stopped.alarm, /第 10 行体素碰撞筛查.*接触候选/);
    assert.equal(stopped.collisionReport.sourceLine, 10);
    assert.equal(stopped.collisionReport.status, 'collision');
    assert.equal(last.status, 'collision');
    assert.ok(last.removedVoxels > 0 && Number(last.nativeVersion) > 0);
    assert.equal(last.cutProgress, last.renderedProgress);
    await page.locator('#play').click();
    const locked = await snapshot(page);
    assert.equal(locked.running, false);
    assertSameMaterial(locked, stopped);
    await page.locator('#reset').click();
    assert.equal(await page.evaluate(() => studio.state.collisionStop), false);
    report.cases.alarm = { program: work.program.text, stopped, queries, reset: true };
  } finally {
    await context.close();
  }
}

async function failAfterCommit(browser, workspace, baseline) {
  const { context, page } = await open(browser);
  try {
    await load(page, workspace);
    await power(page);
    await page.evaluate(() => {
      const fetchReal = window.fetch.bind(window);
      window.nativeFailure = { lost: null, retired: false, postAfterFault: 0 };
      window.fetch = async (url, options) => {
        const requestUrl = String(url);
        const fault = window.nativeFailure;
        if (!requestUrl.includes('/api/native-voxel/v1/stocks/')) return fetchReal(url, options);
        if (options?.method === 'DELETE') {
          const response = await fetchReal(url, options);
          if (requestUrl.endsWith(fault.lost?.actual.stockId)) fault.retired = response.status === 204;
          return response;
        }
        if (options?.method !== 'POST') return fetchReal(url, options);
        if (fault.lost) fault.postAfterFault++;
        const response = await fetchReal(url, options);
        if (!response.ok || fault.lost) return response;
        const actual = JSON.parse(response.headers.get('X-BO-Native'));
        const mirror = studio.scene.inspectMaterialRemoval();
        if (mirror.displayedRemovedVoxels === 0 || Number(actual.removed) === 0) return response;
        await response.arrayBuffer();
        fault.lost = { actual, mirror, injectedStatus: 503 };
        return new Response('模拟设备失败且真实提交响应丢失', { status: 503 });
      };
    });
    await page.locator('#play').click();
    await wait(page, () => window.nativeFailure?.lost && window.nativeFailure.retired &&
      studio.scene.inspectMaterialRemoval().gpuAvailable === false);
    const failed = await snapshot(page);
    const final = await complete(page);
    const injection = await page.evaluate(() => window.nativeFailure);
    assert.equal(injection.lost.actual.stockVersionBefore, injection.lost.mirror.nativeStockVersion);
    assert.equal(BigInt(injection.lost.actual.version), BigInt(injection.lost.actual.stockVersionBefore) + 1n);
    assert.ok(Number(injection.lost.actual.removed) > 0 && injection.lost.mirror.removedVoxels > 0);
    assert.equal(failed.material.nativeStockId, null);
    assert.equal(failed.material.nativeStockVersion, null);
    assert.match(failed.material.gpuError, /503/);
    assert.equal(final.material.gpuBatches, injection.lost.mirror.gpuBatches);
    assert.equal(injection.postAfterFault, 0);
    assert.equal(final.occupancy, baseline.occupancySha256);
    assert.deepEqual(final.chunkKeys, baseline.chunkKeys);
    assert.equal(final.material.removedVoxels, baseline.material.removedVoxels);
    report.cases.simulatedFailure = { injection, failed, final };
  } finally {
    await context.close();
  }
}

(async () => {
  const baseline = JSON.parse(await fs.readFile(baselinePath, 'utf8'));
  assert.equal(baseline.pass, true);
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    if (testMode === 'failure-only') {
      await failAfterCommit(browser, baseline.workspace, baseline.runs[0]);
      console.log('PASS 丢失真实原生提交的响应并注入 HTTP 503，释放旧材料，CPU 完成同一占用');
    } else {
      await recover(browser, baseline.workspace, baseline.runs[0]);
      console.log('PASS 原生 CUDA 在途响应、浏览器工作区恢复、429 重新同步、占用一致');
      await alarm(browser, baseline.workspace);
      console.log('PASS 已确认原生材料后的刀杆碰撞报警，保持停止直至 RESET');
    }
    assert.deepEqual(report.errors, []);
    report.pass = true;
  } catch (error) {
    report.failure = error.stack;
    throw error;
  } finally {
    await fs.writeFile(output, JSON.stringify(report, null, 2), 'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
