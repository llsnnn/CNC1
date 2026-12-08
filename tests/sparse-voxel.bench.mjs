// 日期 2026-11-19。执行者 Codex。运行 node tests/sparse-voxel.bench.mjs [优化前的模块路径]。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SparseVoxelStock } from '../sparse-voxel.js';

const configuration = { width: 160, length: 160, depth: 92, resolution: 1, shape: 'cylinder' };
const geometries = [
  { shape: 'bull', radius: 5, cornerRadius: 2, cuttingLength: 35 },
  { shape: 'taper-ball', radius: 3.7958585, ballRadius: 4, taperAngle: 3, cuttingLength: 35 },
];
const axis = [.5, .5, Math.sqrt(.5)];
const segments = geometries.flatMap((geometry, index) => {
  const p = t => [Math.cos(t / 10) * 38, Math.sin(t / 10) * 38, -55 + index * 20 + t / 30];
  return Array.from({length: 60}, (_, i) => ({geometry, start:{p:p(i), axis}, end:{p:p(i+1), axis}}));
});

function measure(Stock) {
  const started = performance.now();
  const stock = new Stock(configuration);
  const initializationMs = performance.now() - started;
  stock.dirtyChunks.clear();
  const cutStart = performance.now();
  for (const {start, end, geometry} of segments) stock.cutSegment(start, end, geometry);
  const cuttingMs = performance.now() - cutStart;
  const digest = createHash('sha256');
  // 按格检查整个毛坯占用，分块布局和遍历顺序的变化不会影响校验值。
  const row = new Uint8Array(stock.nx);
  for (let z = 0; z < stock.nz; z++) for (let y = 0; y < stock.ny; y++) {
    for (let x = 0; x < stock.nx; x++) row[x] = Number(stock.isSolidIndex(x, y, z));
    digest.update(row);
  }
  const stats = stock.stats();
  return {initializationMs, cuttingMs, occupancySha256:digest.digest('hex'), removedVoxels:stats.removedVoxels,
    programmedSegments:segments.length, cutSamples:stats.cutSamples, dirtyChunks:stats.dirtyChunks};
}

const optimized = measure(SparseVoxelStock);
if (process.argv[2]) {
  const before = await import(pathToFileURL(resolve(process.argv[2])).href);
  const baseline = measure(before.SparseVoxelStock);
  assert.equal(optimized.occupancySha256, baseline.occupancySha256);
  assert.equal(optimized.removedVoxels, baseline.removedVoxels);
  console.log(JSON.stringify({configuration, baseline, optimized, cuttingSpeedup:baseline.cuttingMs/optimized.cuttingMs}, null, 2));
} else {
  console.log(JSON.stringify({configuration, optimized}, null, 2));
}
