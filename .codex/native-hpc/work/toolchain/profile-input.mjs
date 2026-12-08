// 使用现有 CUDA 回归的 AP238 叶轮 T7 输入及块边界生成剖析数据。
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { IMPELLER_STOCK_DIMENSIONS } from '../../../../impeller-stock.js';
import { prepareVoxelGpuBatch } from '../../../../voxel-gpu.js';
import { SparseVoxelStock } from '../../../../sparse-voxel.js';

const sourcePath = new URL('../../../../demo/impeller-toolpaths.json', import.meta.url);
const sourceBytes = readFileSync(sourcePath);
const step = JSON.parse(sourceBytes).steps.find(({ id }) => id === 'id113080');
const profile = { shape: 'bull', radius: 5, cornerRadius: 2, cuttingLength: 35 };
const [width, length, depth] = IMPELLER_STOCK_DIMENSIONS;
// CUDA 掩码服务只读布局和刀位，不读取毛坯占用。
const stock = new SparseVoxelStock({ width, length, depth, resolution: .5 });
const segments = [];
for (const path of step.paths.filter(path => !path.rapid && path.rpm)) {
  const poses = path.positions.map(([x, y, z], i) => ({
    p: [x, y, z + 38.148899254016], axis: path.directions[i],
  }));
  for (let i = 1; i < poses.length; i++) segments.push([poses[i - 1], poses[i], profile]);
  if (segments.length >= 96) break;
}
const batch = prepareVoxelGpuBatch(stock, segments.slice(0, 96));
if (!batch || batch.cutSegments !== 96 || batch.candidateVoxels === 0) {
  throw new Error('T7 剖析输入不完整');
}
const bytes = Buffer.from(batch.body);
writeFileSync(new URL('./t7-mask-input.bin', import.meta.url), bytes);
console.log(JSON.stringify({
  sourceSha256: createHash('sha256').update(sourceBytes).digest('hex'),
  requestSha256: createHash('sha256').update(bytes).digest('hex'),
  step: step.id, resolution: .5, chunkSize: stock.chunkSize, width, length, depth,
  cutSegments: batch.cutSegments, cutSamples: batch.cutSamples,
  candidateVoxels: batch.candidateVoxels, requestBytes: bytes.length,
}, null, 2));
