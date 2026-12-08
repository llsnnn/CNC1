// 日期 2026-11-19。执行者 Codex。BO_CNC_URL 指向启用 CUDA 的本机桌面服务。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { IMPELLER_STOCK_ASSET, IMPELLER_STOCK_DIMENSIONS } from '../impeller-stock.js';
import { MachineScene } from '../scene.js';
import { SparseVoxelStock } from '../sparse-voxel.js';
import { cutVoxelGpu, prepareVoxelGpuBatch, VoxelGpuHttpError } from '../voxel-gpu.js';

const base = process.env.BO_CNC_URL;
const endpoint = base ? new URL('/api/voxel-gpu', base).href : undefined;

function createMachineScene() {
  const points = [-15, -8, 0, 8, 16].map(x => ({
    p: [x, 0, -45], toolShape: 'flat', toolRadius: 8, toolGeometry: { cuttingLength: 50 },
  }));
  const stock = new SparseVoxelStock({ width: 48, length: 48, depth: 60, resolution: .5, chunkSize: 32 });
  stock.dirtyChunks.clear();
  const scene = Object.assign(Object.create(MachineScene.prototype), {
    system: 'five-axis', voxelMode: true, voxelStock: stock, voxelStaged: new Map(),
    cutPoints: points, cutIndex: 0, cutT: 0, cutProgress: 0,
    voxelSegmentBudget: 1, voxelCutBudgetMs: 10,
    voxelGpu: { status: { available: true }, batches: 0, milliseconds: 0 },
    rebuildVoxelStock() { stock.dirtyChunks.clear(); },
    spawnChips() {},
    invalidate() {},
  });
  return { scene, stock, points };
}

function removalResponse(stock, [x, y, z]) {
  // 模拟服务仅报告一个已知命中的体素，便于判定过期响应是否修改毛坯。
  const { chunkSize: side, width, length, depth, resolution } = stock;
  const cells = [x + width / 2, y + length / 2, z + depth].map(value => Math.floor(value / resolution));
  const [ix, iy, iz] = cells.map(index => index % side);
  const bit = ix + side * (iy + side * iz);
  const mask = new Uint32Array(3 + side ** 3 / 32);
  mask.set(cells.map(index => Math.floor(index / side)));
  mask[3 + Math.floor(bit / 32)] = 1 << (bit % 32);
  return new Response(mask, { headers: { 'Content-Type': 'application/octet-stream' } });
}

const settleGpuBatch = () => new Promise(resolve => setImmediate(resolve));

test('五轴时间轴追赶批次扩大时仍按原刀路边界提交', async t => {
  const { scene } = createMachineScene();
  const points = Array.from({ length: 101 }, (_, index) => ({
    p: [-10 + index * .2, 0, -12], toolRadius: 8, toolGeometry: { cuttingLength: 18 },
  }));
  scene.voxelSegmentBudget = 96;
  scene.cutPoints = points;
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return new Response(new Uint8Array(), { headers: { 'Content-Type': 'application/octet-stream' } });
  });
  scene.updateMaterialRemoval(points, 1, 1, { realtime: true });
  await settleGpuBatch();
  assert.equal(scene.cutProgress, .24);
  scene.updateMaterialRemoval(points, 1, 1, { realtime: true, catchUp: true });
  await settleGpuBatch();
  assert.equal(scene.cutProgress, 1);
  assert.equal(requests, 2);
});

test('场景收到 429 后继续 CPU 去料，并在冷却结束后恢复 CUDA', async t => {
  const { scene, stock, points } = createMachineScene();
  const cpuCut = [-15, 0, -45], gpuCut = [4, 0, -44];
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++requests === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '1' } });
    return removalResponse(stock, gpuCut);
  });

  scene.updateMaterialRemoval(points, 1, 1, { realtime: true });
  assert.ok(scene.voxelGpu.task);
  await settleGpuBatch();
  assert.equal(scene.voxelGpu.task, null);
  assert.equal(scene.voxelGpu.status.available, true);
  assert.equal(scene.cutProgress, 0);

  scene.updateMaterialRemoval(points, 1, 1, { realtime: true });
  assert.equal(requests, 1);
  assert.ok(scene.cutProgress > 0 && scene.cutProgress < 1);
  assert.equal(stock.isSolidAt(cpuCut), false);
  assert.equal(stock.isSolidAt(gpuCut), true);
  const cpuRemoved = stock.removedVoxels;
  const cpuProgress = scene.cutProgress;

  scene.voxelGpu.retryAt = 0;
  scene.updateMaterialRemoval(points, 1, 1, { realtime: true });
  await settleGpuBatch();
  assert.equal(requests, 2);
  assert.equal(scene.voxelGpu.batches, 1);
  assert.ok(scene.cutProgress > cpuProgress);
  assert.equal(stock.isSolidAt(gpuCut), false);
  assert.equal(stock.removedVoxels, cpuRemoved + 1);
});

test('取消 CUDA 批次后，即使传输延迟返回也不会推进游标或修改实体', async t => {
  const { scene, stock, points } = createMachineScene();
  const location = [-15, 0, -45];
  let deliver, signal;
  t.mock.method(globalThis, 'fetch', (_url, options) => {
    signal = options.signal;
    return new Promise(resolve => { deliver = resolve; });
  });

  scene.updateMaterialRemoval(points, 1, 1, { realtime: true });
  assert.equal(signal.aborted, false);
  scene.cancelVoxelGpuBatch();
  assert.equal(signal.aborted, true);
  deliver(removalResponse(stock, location));
  await settleGpuBatch();

  assert.equal(scene.voxelGpu.task, null);
  assert.equal(scene.voxelGpu.batches, 0);
  assert.equal(scene.cutProgress, 0);
  assert.equal(stock.isSolidAt(location), true);
  assert.equal(stock.removedVoxels, 0);
});

async function gpuSweep(stock, segments) {
  const started = performance.now();
  const prepared = prepareVoxelGpuBatch(stock, segments);
  assert.ok(prepared);
  const masks = await cutVoxelGpu(stock, prepared, { endpoint });
  stock.applyRemovalMasks(masks, prepared);
  return { elapsedMs: performance.now() - started, candidates: prepared.candidateVoxels, responseBytes: masks.byteLength };
}

function sameOccupancy(cpu, gpu) {
  assert.deepEqual(gpu.stats(), cpu.stats());
  assert.deepEqual(gpu.dirtyChunks, cpu.dirtyChunks);
  assert.equal(gpu.chunks.size, cpu.chunks.size);
  const digest = createHash('sha256');
  for (const [key, expected] of cpu.chunks) {
    const actual = gpu.chunks.get(key);
    assert.deepEqual(actual, expected, `分块 ${key} 占用`);
    digest.update(actual.data);
  }
  return digest.digest('hex');
}

test('CUDA 与 CPU 对平底、球头、圆角、锥球和块边界的占用一致', { skip: !endpoint }, async () => {
  const status = await (await fetch(endpoint)).json();
  assert.equal(status.available, true, JSON.stringify(status));
  const axes = [[0, 0, 1], [.48, -.64, .6], [-.6, .6, Math.sqrt(.28)], [1, 0, 0], [0, 0, 1]];
  const start = [-22, -21, -35];
  const positions = [start, [-4, -7, -26], [2, 0, -11], [5, 0, -5], [23.2, 17.8, -3]];
  const geometries = [
    { shape: 'flat', radius: 3, cuttingLength: 11 },
    { shape: 'ball', radius: 3, cuttingLength: 12, ballRadius: 3 },
    { shape: 'bull', radius: 4, cornerRadius: 1.7, cuttingLength: 15 },
    { shape: 'taper-ball', radius: 3, ballRadius: 3.1, taperAngle: 3, cuttingLength: 16 },
  ];
  const segments = geometries.map((geometry, i) => [
    { p: positions[i], axis: axes[i] }, { p: positions[i + 1], axis: axes[i + 1] }, geometry,
  ]);
  segments.push([{ p: [80, 80, 80] }, { p: [81, 79, 81] }, geometries[0]]);
  for (const chunkSize of [8, 16, 32]) {
    const options = { width: 44, length: 39, depth: 36.1, shape: 'cylinder', resolution: .7, chunkSize };
    const cpu = new SparseVoxelStock(options), gpu = new SparseVoxelStock(options);
    cpu.dirtyChunks.clear();
    gpu.dirtyChunks.clear();
    for (const segment of segments) cpu.cutSegment(...segment);
    await gpuSweep(gpu, segments);
    assert.ok(gpu.removedVoxels > 0);
    sameOccupancy(cpu, gpu);
    const unchanged = gpu.removedVoxels;
    await gpuSweep(gpu, segments);
    assert.equal(gpu.removedVoxels, unchanged);
    gpu.reset();
    assert.equal(gpu.removedVoxels, 0);
  }
});

test('0.25 mm 矩形毛坯的倾斜锥球切削与 CUDA 逐块相同', { skip: !endpoint }, async () => {
  const options = { width: 16, length: 13, depth: 10, resolution: .25, chunkSize: 16 };
  const cpu = new SparseVoxelStock(options), gpu = new SparseVoxelStock(options);
  const segments = [[{ p: [-4, -2, -5], axis: [0, 0, 1] }, { p: [3, 1, -4], axis: [.6, 0, .8] },
    { shape: 'taper-ball', radius: 2, ballRadius: 1.5, taperAngle: 6, cuttingLength: 5 }]];
  cpu.cutSegment(...segments[0]);
  await gpuSweep(gpu, segments);
  assert.ok(gpu.removedVoxels > 0);
  sameOccupancy(cpu, gpu);
});

test('本机 CUDA 忙时立即拒绝积压，完成后仍能处理同一批', { skip: !endpoint }, async () => {
  const stock = new SparseVoxelStock({ width: 80, length: 80, depth: 80, resolution: .5, chunkSize: 32 });
  const axis = [.6, 0, .8], profile = { shape: 'bull', radius: 5, cornerRadius: 2, cuttingLength: 35 };
  const segments = Array.from({ length: 64 }, (_, index) => [
    { p: [-15 + index * .5, -9, -55], axis },
    { p: [-15 + index * .5, -5, -55], axis },
    profile,
  ]);
  const prepared = prepareVoxelGpuBatch(stock, segments);
  assert.ok(prepared && prepared.candidateVoxels > 10_000_000);
  const expected = await cutVoxelGpu(stock, prepared, { endpoint });
  assert.ok(expected.length > 0);
  // 四路并发足以覆盖单槽 admission，同时避免 Windows 本地 HTTP 客户端在八个大请求下偶发重置连接。
  const simultaneous = await Promise.allSettled(
    Array.from({ length: 4 }, () => cutVoxelGpu(stock, prepared, { endpoint })),
  );
  const accepted = simultaneous.filter(result => result.status === 'fulfilled');
  const rejected = simultaneous.filter(result => result.status === 'rejected');
  assert.ok(accepted.length > 0 && rejected.length > 0, '至少一批进入 CUDA 槽，其余并发请求含忙碌响应');
  for (const { value } of accepted) assert.deepEqual(value, expected);
  for (const { reason } of rejected) {
    assert.ok(reason instanceof VoxelGpuHttpError);
    assert.equal(reason.status, 429);
    assert.equal(reason.retryAfter, '1');
  }
  assert.deepEqual(await cutVoxelGpu(stock, prepared, { endpoint }), expected);
  console.log(JSON.stringify({ accepted: accepted.length, deferred: rejected.length, candidates: prepared.candidateVoxels }));
});

test('AP238 叶轮 T7 实测占用、传输与计算耗时', { skip: !endpoint }, async () => {
  const status = await (await fetch(endpoint)).json();
  assert.equal(status.available, true, JSON.stringify(status));
  const source = JSON.parse(readFileSync(new URL('../demo/impeller-toolpaths.json', import.meta.url), 'utf8'));
  const mesh = JSON.parse(readFileSync(new URL(`../${IMPELLER_STOCK_ASSET}`, import.meta.url), 'utf8'));
  const [width, length, depth] = IMPELLER_STOCK_DIMENSIONS;
  const step = source.steps.find(({id}) => id === 'id113080');
  const profile = { shape: 'bull', radius: 5, cornerRadius: 2, cuttingLength: 35 };
  const segments = [];
  for (const path of step.paths.filter(path => !path.rapid && path.rpm)) {
    const poses = path.positions.map(([x, y, z], i) => ({ p: [x, y, z + 38.148899254016], axis: path.directions[i] }));
    for (let i = 1; i < poses.length; i++) segments.push([poses[i - 1], poses[i], profile]);
    if (segments.length >= 576) break;
  }
  const batches = Array.from({length: 6}, (_, i) => segments.slice(i * 96, (i + 1) * 96));
  assert.ok(batches.every(batch => batch.length === 96));
  const report = [];
  for (const resolution of [1, .5]) {
    const options = { width, length, depth, shape: 'impeller-preform', mesh, resolution };
    const cpu = new SparseVoxelStock(options), gpu = new SparseVoxelStock(options);
    cpu.dirtyChunks.clear();
    gpu.dirtyChunks.clear();
    const cpuStarted = performance.now();
    for (const batch of batches) for (const sample of batch) cpu.cutSegment(...sample);
    const cpuMs = performance.now() - cpuStarted;
    const measurements = [];
    for (const batch of batches) measurements.push(await gpuSweep(gpu, batch));
    const gpuMs = measurements.reduce((total, row) => total + row.elapsedMs, 0);
    assert.ok(gpu.removedVoxels > 0);
    const occupancySha256 = sameOccupancy(cpu, gpu);
    report.push({ resolution, cpuMs, gpuMs, speedup: cpuMs / gpuMs,
      removedVoxels: gpu.removedVoxels, occupancySha256, measurements });
  }
  console.log(JSON.stringify({ device: status.device, cutSegments: batches.length * 96, report }));
});



