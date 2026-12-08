// CUDA 批量计算使用与 CPU 相同的行进姿态，数据包以小端顺序发送给本机服务。
const ENDPOINT = '/api/voxel-gpu';
const HEADER_BYTES = 48;
const SAMPLE_VALUES = 20;
const MAX_SAMPLES = 16384;
const MAX_CANDIDATE_VOXELS = 128_000_000;
const SHAPES = Object.freeze({ flat: 0, ball: 1, bull: 2, 'taper-ball': 3 });
const clampIndex = (value, length) => Math.max(0, Math.min(length - 1, value));

// CUDA 协议和原生材料服务共用同一份毫米网格头。
export function writeVoxelGridHeader(stock, buffer) {
  const { nx, ny, nz, chunkSize, width, length, depth, resolution } = stock;
  const view = new DataView(buffer);
  [nx, ny, nz, chunkSize].forEach((value, index) => view.setUint32(index * 4, value, true));
  [-width / 2, -length / 2, -depth, resolution].forEach((value, index) => view.setFloat64(16 + index * 8, value, true));
  return view;
}

export class VoxelGpuHttpError extends Error {
  constructor(response) {
    super(`CUDA 去料失败 (${response.status})`);
    this.name = 'VoxelGpuHttpError';
    this.status = response.status;
    this.retryAfter = response.headers.get('Retry-After');
  }
}

export async function probeVoxelGpu() {
  try {
    const response = await fetch(ENDPOINT);
    if (response.ok) return await response.json();
  } catch (error) {
    return { available: false, reason: error.message };
  }
  return { available: false, reason: '当前服务未提供 CUDA 去料' };
}

export function prepareVoxelGpuBatch(stock, segments) {
  if (![8, 16, 32].includes(stock.chunkSize) || !segments.length || segments.length > MAX_SAMPLES) return null;
  const { nx, ny, nz, chunkSize, width, length, depth, resolution: step } = stock;
  const ox = -width / 2, oy = -length / 2, oz = -depth;
  const stockX = ox + nx * step, stockY = oy + ny * step, stockZ = oz + nz * step;
  const samples = [];
  let cutSamples = 0, candidateVoxels = 0, oversized = false;

  // 只上传可能接触毛坯的姿态。统计继续记录全部采样，保证与 CPU 计算口径相同。
  for (const [start, end, geometry] of segments) {
    cutSamples += stock.visitSegmentSamples(start, end, geometry, (tx, ty, tz, ax, ay, az, profile) => {
      if (oversized) return;
      const { boundRadius: r, reach } = profile;
      const x = tx + ax * reach, y = ty + ay * reach, z = tz + az * reach;
      const minX = Math.min(tx, x) - r, maxX = Math.max(tx, x) + r;
      const minY = Math.min(ty, y) - r, maxY = Math.max(ty, y) + r;
      const minZ = Math.min(tz, z) - r, maxZ = Math.max(tz, z) + r;
      if (maxX < ox || minX > stockX || maxY < oy || minY > stockY || maxZ < oz || minZ > stockZ) return;
      candidateVoxels += (clampIndex(Math.ceil((maxX - ox) / step), nx) - clampIndex(Math.floor((minX - ox) / step), nx) + 1) *
        (clampIndex(Math.ceil((maxY - oy) / step), ny) - clampIndex(Math.floor((minY - oy) / step), ny) + 1) *
        (clampIndex(Math.ceil((maxZ - oz) / step), nz) - clampIndex(Math.floor((minZ - oz) / step), nz) + 1);
      if (samples.length >= MAX_SAMPLES || candidateVoxels > MAX_CANDIDATE_VOXELS) {
        oversized = true;
        return;
      }
      samples.push([
        tx, ty, tz, ax, ay, az, SHAPES[profile.shape] || 0, r, profile.ballRadius, profile.cornerRadius,
        profile.taper, profile.cuttingLength, reach, profile.padding, profile.radiusSquared,
        profile.ballSquared, profile.cornerSquared, profile.shoulderRadius, profile.tangentHeight ?? 0, profile.tangentRadius ?? 0,
      ]);
    });
    if (oversized) return null;
  }

  const body = new ArrayBuffer(HEADER_BYTES + samples.length * SAMPLE_VALUES * 8);
  const metadata = writeVoxelGridHeader(stock, body);
  let offset = HEADER_BYTES;
  for (const sample of samples) for (const value of sample) {
    metadata.setFloat64(offset, value, true);
    offset += 8;
  }
  return { body, cutSegments: segments.length, cutSamples, candidateVoxels };
}

export async function cutVoxelGpu(stock, prepared, { signal, endpoint = ENDPOINT } = {}) {
  if (prepared.body.byteLength === HEADER_BYTES) return new Uint32Array(0);
  const response = await fetch(endpoint, {
    method: 'POST', body: prepared.body, signal, headers: { 'Content-Type': 'application/octet-stream' },
  });
  if (!response.ok) throw new VoxelGpuHttpError(response);
  if (!response.headers.get('content-type')?.startsWith('application/octet-stream')) throw new Error('CUDA 去料响应格式异常');
  const buffer = await response.arrayBuffer();
  const recordBytes = (3 + stock.chunkSize ** 3 / 32) * 4;
  if (buffer.byteLength % recordBytes) throw new Error('CUDA 去料响应长度异常');
  // Windows x64 上 TypedArray 原生采用同样的小端顺序。
  return new Uint32Array(buffer);
}
