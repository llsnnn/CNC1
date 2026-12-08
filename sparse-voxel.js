// 日期：2026-11-19；执行者：Codex。
//
// 稀疏分块体素材料内核。数据按 16^3 分块保存，只为仍包含材料的分配块
// 建立 Uint8Array；刀具扫掠只访问扫掠包围盒内的体素。Three.js 负责显示，
// 本模块只负责材料占用、刀具求差和局部网格数据，便于无 WebGL 单元测试。

import { Quaternion, Vector3 } from 'three';
import { surfaceNet } from 'three/addons/libs/surfaceNet.js';
import { resolveMillCutter } from './mill-cutter.js';
import { meshStockRows } from './impeller-stock.js';

const DIRECTIONS = [
  [-1, 0, 0, 0], [1, 0, 0, 1],
  [0, -1, 0, 2], [0, 1, 0, 3],
  [0, 0, -1, 4], [0, 0, 1, 5],
];
const NEIGHBOR_OFFSETS = Array.from({ length: 27 }, (_, i) => [i % 3 - 1, Math.floor(i / 3) % 3 - 1, Math.floor(i / 9) - 1]);
const BOUNDARY_NEIGHBORS = Uint32Array.from({ length: 64 }, (_, mask) => NEIGHBOR_OFFSETS.reduce((bits, offset, i) =>
  offset.every((direction, axis) => direction === 0 || mask & (1 << (axis * 2 + Number(direction > 0)))) ? bits | (1 << i) : bits, 0));

function voxelBoundary(x, y, z, last) {
  return (x === 0 ? 1 : x === last ? 2 : 0) |
    (y === 0 ? 4 : y === last ? 8 : 0) | (z === 0 ? 16 : z === last ? 32 : 0);
}

const finite = value => Number.isFinite(Number(value));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const lerp = (a, b, t) => a + (b - a) * t;

function normalize(vector) {
  const length = Math.hypot(...vector);
  if (length < 1e-12) return [0, 0, 1];
  return vector.map(value => value / length);
}

function dot(left, right) { return left[0] * right[0] + left[1] * right[1] + left[2] * right[2]; }
function sub(left, right) { return left.map((value, index) => value - right[index]); }
function chunkKey(cx, cy, cz) { return `${cx},${cy},${cz}`; }

function clippedSegmentFractions(start, end, stock, expansion) {
  const minimum = [-stock.width / 2 - expansion, -stock.length / 2 - expansion, -stock.depth - expansion];
  const maximum = [stock.nx, stock.ny, stock.nz].map((size, axis) => minimum[axis] + size * stock.resolution + 2 * expansion);
  let enter = 0, leave = 1;
  for (let axis = 0; axis < 3; axis++) {
    const delta = end[axis] - start[axis];
    if (Math.abs(delta) < 1e-12) {
      if (start[axis] < minimum[axis] || start[axis] > maximum[axis]) return null;
      continue;
    }
    let first = (minimum[axis] - start[axis]) / delta;
    let last = (maximum[axis] - start[axis]) / delta;
    if (first > last) [first, last] = [last, first];
    enter = Math.max(enter, first);
    leave = Math.min(leave, last);
    if (enter > leave) return null;
  }
  return [enter, leave];
}

const CUBE_CORNERS = Array.from({ length: 8 }, (_, i) => [i & 1, (i >> 1) & 1, i >> 2]);
const CUBE_EDGES = CUBE_CORNERS.flatMap((_, corner) => [1, 2, 4].filter(bit => !(corner & bit)).map(bit => [corner, corner | bit]));
const EDGE_IDS = CUBE_CORNERS.map((_, a) => CUBE_CORNERS.map((_, b) => CUBE_EDGES.findIndex(([lo, hi]) => a === lo && b === hi || a === hi && b === lo)));
const CUBE_FACES = [1, 2, 4].flatMap(axis => {
  const [u, v] = [1, 2, 4].filter(bit => bit !== axis);
  return [0, axis].map(a => [a, a | u, a | u | v, a | v]);
});

function surfaceCases() {
  return Array.from({ length: 256 }, (_, mask) => {
    const solid = corner => !!(mask & (1 << corner));
    const groups = CUBE_EDGES.map(([a, b], i) => solid(a) !== solid(b) ? i : -1);
    const connect = (edge, next) => {
      const previous = groups[edge], target = groups[next];
      if (previous === target) return;
      for (let i = 0; i < groups.length; i++) if (groups[i] === previous) groups[i] = target;
    };
    // 棋盘格面按实心角分别配对，避免连接仅在棱边相接的材料。
    for (const face of CUBE_FACES) {
      const edges = face.map((corner, i) => EDGE_IDS[corner][face[(i + 1) % 4]]);
      const crossing = edges.filter(edge => groups[edge] >= 0);
      if (crossing.length === 2) connect(...crossing);
      if (crossing.length === 4) for (let i = 0; i < 4; i++) {
        if (solid(face[i])) connect(edges[i], edges[(i + 3) % 4]);
      }
    }
    const surface = new Map();
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      if (group < 0) continue;
      if (!surface.has(group)) surface.set(group, []);
      surface.get(group).push(i);
    }
    const vertices = [];
    for (const edges of surface.values()) {
      const point = [0, 0, 0];
      for (const edge of edges) {
        const [a, b] = CUBE_EDGES[edge];
        for (let axis = 0; axis < 3; axis++) point[axis] += (CUBE_CORNERS[a][axis] + CUBE_CORNERS[b][axis]) / 2;
      }
      for (let axis = 0; axis < 3; axis++) point[axis] /= edges.length;
      // 同一小格只依赖八个体素中心。三线性场梯度跨分块可重复计算。
      const gradient = [0, 0, 0];
      for (let axis = 0; axis < 3; axis++) {
        const bit = 1 << axis;
        for (let corner = 0; corner < 8; corner++) {
          if (corner & bit) continue;
          let weight = Number(solid(corner)) - Number(solid(corner | bit));
          for (let other = 0; other < 3; other++) if (axis !== other) {
            weight *= CUBE_CORNERS[corner][other] ? point[other] : 1 - point[other];
          }
          gradient[axis] += weight;
        }
      }
      if (Math.hypot(...gradient) < 1e-12) {
        const [a, b] = CUBE_EDGES[edges[0]];
        gradient[Math.log2(a ^ b)] = solid(a) ? 1 : -1;
      }
      for (const edge of edges) groups[edge] = vertices.length;
      vertices.push({ point, normal: normalize(gradient) });
    }
    return { groups, vertices };
  });
}

const SURFACE_CASES = surfaceCases();

function baseStockSignature(chunks, legacy = false) {
  let first = 0x811c9dc5, second = 0x9e3779b9;
  const add = value => {
    first = Math.imul(first ^ value, 0x01000193);
    second = Math.imul(second ^ (value + 1), 0x85ebca6b);
  };
  const ordered = [...chunks.values()].sort((left, right) => left.cz - right.cz || left.cy - right.cy || left.cx - right.cx);
  for (const chunk of ordered) {
    for (const coordinate of [chunk.cx, chunk.cy, chunk.cz]) {
      add(coordinate & 255); add((coordinate >>> 8) & 255);
      add((coordinate >>> 16) & 255); add((coordinate >>> 24) & 255);
    }
    if (!legacy) {
      const full = chunk.solid === chunk.data.length;
      // 形状和块长另有校验，完整实心块只需一个标志。边界块仍逐体素校验。
      add(full ? 2 : 3);
      if (full) continue;
    }
    for (const solid of chunk.data) add(solid);
  }
  return `${legacy ? '' : 'b2-'}${ordered.length}-${(first >>> 0).toString(16)}-${(second >>> 0).toString(16)}`;
}

const preparedVoxelStates = new WeakMap();

function bytesToBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + 0x8000)));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('体素断点删除位图不是规范 Base64');
  }
  let binary;
  try { binary = atob(value); }
  catch { throw new Error('体素断点删除位图无法解码'); }
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  if (bytesToBase64(bytes) !== value) throw new Error('体素断点删除位图不是规范 Base64');
  return bytes;
}

function cutterProfile(geometry) {
  const cutter = resolveMillCutter(geometry);
  const { shape, radius, ballRadius, cornerRadius, cuttingLength, endRadius, taper } = cutter;
  // 按体素中心判断标称刀具截面。不能用扩大刀具来消除网格台阶。
  const padding = 0;
  const crownBound = shape === 'taper-ball' || shape === 'ball' ? ballRadius + padding : 0;
  return {
    ...cutter, boundRadius: Math.max(crownBound, endRadius + padding * (1 + taper)), reach: cuttingLength, padding,
    radiusSquared: (radius + padding) ** 2,
    ballSquared: (ballRadius + padding) ** 2,
    cornerSquared: cornerRadius ** 2,
    shoulderRadius: radius - cornerRadius + padding,
  };
}

function cutterContains(dx, dy, dz, ax, ay, az, axial, profile) {
  const { shape, ballRadius, padding, cuttingLength, cornerRadius } = profile;
  if ((shape === 'ball' && axial <= ballRadius) || (shape === 'taper-ball' && axial <= profile.tangentHeight)) {
    const sx = dx - ax * ballRadius, sy = dy - ay * ballRadius, sz = dz - az * ballRadius;
    return sx * sx + sy * sy + sz * sz <= profile.ballSquared;
  }
  if (axial < -padding || axial > cuttingLength + padding) return false;
  const radialSquared = dx * dx + dy * dy + dz * dz - axial * axial;
  if (shape === 'bull' && axial < cornerRadius) {
    const distance = cornerRadius - axial;
    const radius = profile.shoulderRadius + Math.sqrt(Math.max(0, profile.cornerSquared - distance * distance));
    return radialSquared <= radius * radius;
  }
  if (shape === 'taper-ball') {
    const radius = profile.tangentRadius + profile.taper * (axial - profile.tangentHeight) + padding;
    return radialSquared <= radius * radius;
  }
  if (shape === 'ball') return radialSquared <= profile.ballSquared;
  return radialSquared <= profile.radiusSquared;
}

export class SparseVoxelStock {
  constructor({ width, length, depth, resolution = 1, chunkSize = 16, shape = 'box', mesh = null, smoothNormals = true } = {}) {
    if (![width, length, depth, resolution].every(finite) || width <= 0 || length <= 0 || depth <= 0 || resolution <= 0) {
      throw new Error('稀疏体素毛坯尺寸和分辨率必须为正数');
    }
    this.width = Number(width);
    this.length = Number(length);
    this.depth = Number(depth);
    this.resolution = Number(resolution);
    this.chunkSize = Math.max(4, Math.floor(Number(chunkSize) || 16));
    this.shape = ['box', 'cylinder', 'impeller-preform', 'custom-mesh'].includes(shape) ? shape : 'box';
    this.mesh = mesh;
    // 平滑曲面只属于派生显示网格，不参与材料占用、快照或 CUDA 计算。
    this.smoothNormals = smoothNormals !== false;
    this.nx = Math.ceil(this.width / this.resolution);
    this.ny = Math.ceil(this.length / this.resolution);
    this.nz = Math.ceil(this.depth / this.resolution);
    this.chunkCounts = [this.nx, this.ny, this.nz].map(count => Math.ceil(count / this.chunkSize));
    this.chunks = new Map();
    this.baseChunks = null;
    this.dirtyChunks = new Set();
    this.removedVoxels = 0;
    this.materialVoxels = 0;
    this.cutSegments = 0;
    this.cutSamples = 0;
    this.reset();
    this.baseSignature = baseStockSignature(this.baseChunks);
  }

  reset() {
    // 复位和恢复可能重新加入材料，之前通过的净空检查届时必须重算。
    this.restorationRevision = (this.restorationRevision || 0) + 1;
    this.chunks.clear();
    this.dirtyChunks.clear();
    this.removedVoxels = 0;
    this.materialVoxels = 0;
    this.cutSegments = 0;
    this.cutSamples = 0;
    if (this.baseChunks) {
      for (const [key, base] of this.baseChunks) {
        this.chunks.set(key, { ...base, shared: true });
        this.materialVoxels += base.solid;
      }
    } else {
      this.initializeStock();
      this.baseChunks = new Map([...this.chunks].map(([key, chunk]) => [key, { ...chunk }]));
    }
    this.markAllDirty();
  }

  exportState() {
    const chunks = [];
    let removedVoxels = 0;
    const byteLength = Math.ceil(this.chunkSize ** 3 / 8);
    for (const [key, base] of this.baseChunks) {
      const current = this.chunks.get(key);
      if (current?.data === base.data) continue;
      const removedMask = new Uint8Array(byteLength);
      let removedInChunk = 0;
      for (let index = 0; index < base.data.length; index++) {
        if (base.data[index] && !current?.data[index]) {
          removedMask[index >> 3] |= 1 << (index & 7);
          removedInChunk++;
        }
      }
      if (!removedInChunk) continue;
      chunks.push({ cx: base.cx, cy: base.cy, cz: base.cz, removedMask: bytesToBase64(removedMask) });
      removedVoxels += removedInChunk;
    }
    chunks.sort((left, right) => left.cz - right.cz || left.cy - right.cy || left.cx - right.cx);
    const materialVoxels = [...this.baseChunks.values()].reduce((total, chunk) => total + chunk.solid, 0) - removedVoxels;
    return {
      backend: 'sparse-voxel-v1', version: 1,
      baseSignature: this.baseSignature,
      geometry: {
        width: this.width, length: this.length, depth: this.depth, resolution: this.resolution,
        chunkSize: this.chunkSize, shape: this.shape, nx: this.nx, ny: this.ny, nz: this.nz,
      },
      materialVoxels, removedVoxels, chunks,
    };
  }

  validateState(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || snapshot.backend !== 'sparse-voxel-v1' || snapshot.version !== 1) {
      throw new Error('不支持的稀疏体素材料断点版本');
    }
    const geometry = snapshot.geometry;
    const expectedGeometry = {
      width: this.width, length: this.length, depth: this.depth, resolution: this.resolution,
      chunkSize: this.chunkSize, shape: this.shape, nx: this.nx, ny: this.ny, nz: this.nz,
    };
    if (!geometry || typeof geometry !== 'object' ||
        Object.keys(expectedGeometry).some(key => geometry[key] !== expectedGeometry[key]) ||
        Object.keys(geometry).length !== Object.keys(expectedGeometry).length) {
      throw new Error('体素断点的毛坯尺寸、分辨率、分块或形状与当前毛坯不符');
    }
    if (snapshot.baseSignature !== this.baseSignature) {
      if (typeof snapshot.baseSignature !== 'string' || !/^\d+-[\da-f]+-[\da-f]+$/.test(snapshot.baseSignature) ||
          snapshot.baseSignature !== (this.legacyBaseSignature ??= baseStockSignature(this.baseChunks, true))) {
        throw new Error('体素断点的原始毛坯占用与当前毛坯不一致');
      }
    }
    const baseMaterialVoxels = [...this.baseChunks.values()].reduce((total, chunk) => total + chunk.solid, 0);
    if (!Number.isSafeInteger(snapshot.materialVoxels) || !Number.isSafeInteger(snapshot.removedVoxels) ||
        snapshot.materialVoxels < 0 || snapshot.removedVoxels < 0 || snapshot.removedVoxels > baseMaterialVoxels ||
        snapshot.materialVoxels + snapshot.removedVoxels !== baseMaterialVoxels) {
      throw new Error('体素断点材料计数与当前毛坯不一致');
    }
    if (!Array.isArray(snapshot.chunks) || snapshot.chunks.length > this.baseChunks.size) {
      throw new Error('体素断点分块列表无效');
    }

    const chunkCounts = [Math.ceil(this.nx / this.chunkSize), Math.ceil(this.ny / this.chunkSize), Math.ceil(this.nz / this.chunkSize)];
    const voxelCount = this.chunkSize ** 3;
    const byteLength = Math.ceil(voxelCount / 8);
    const removals = new Map();
    let removedVoxels = 0;
    let previousOrder = -1;
    for (const entry of snapshot.chunks) {
      if (!entry || typeof entry !== 'object') throw new Error('体素断点包含无效分块');
      const { cx, cy, cz } = entry;
      if (![cx, cy, cz].every(Number.isSafeInteger) || cx < 0 || cy < 0 || cz < 0 ||
          cx >= chunkCounts[0] || cy >= chunkCounts[1] || cz >= chunkCounts[2]) {
        throw new Error('体素断点包含超出毛坯范围的分块坐标');
      }
      const order = (cz * chunkCounts[1] + cy) * chunkCounts[0] + cx;
      if (order <= previousOrder) throw new Error('体素断点分块坐标重复或未按规范排序');
      previousOrder = order;
      const key = chunkKey(cx, cy, cz), base = this.baseChunks.get(key);
      if (!base) throw new Error('体素断点引用了毛坯中不存在的分块');
      const mask = base64ToBytes(entry.removedMask);
      if (mask.length !== byteLength) throw new Error('体素断点删除位图长度与分块尺寸不符');
      let removedInChunk = 0;
      for (let index = 0; index < voxelCount; index++) {
        if (!(mask[index >> 3] & (1 << (index & 7)))) continue;
        if (!base.data[index]) throw new Error('体素断点试图删除毛坯中原本不存在的材料');
        removedInChunk++;
      }
      for (let index = voxelCount; index < byteLength * 8; index++) {
        if (mask[index >> 3] & (1 << (index & 7))) throw new Error('体素断点位图包含分块之外的体素');
      }
      if (!removedInChunk) throw new Error('体素断点包含空删除分块');
      removals.set(key, mask);
      removedVoxels += removedInChunk;
    }
    if (removedVoxels !== snapshot.removedVoxels || snapshot.materialVoxels !== baseMaterialVoxels - removedVoxels) {
      throw new Error('体素断点删除位图与材料计数不一致');
    }

    const chunks = new Map();
    for (const [key, base] of this.baseChunks) {
      let solid = base.solid;
      const mask = removals.get(key);
      const data = mask ? base.data.slice() : base.data;
      if (mask) for (let index = 0; index < voxelCount; index++) {
        if (mask[index >> 3] & (1 << (index & 7))) {
          data[index] = 0;
          solid--;
        }
      }
      if (solid) chunks.set(key, { cx: base.cx, cy: base.cy, cz: base.cz, data, solid, shared: true });
    }
    const prepared = Object.freeze({
      backend: 'sparse-voxel-v1', version: 1,
      geometry: Object.freeze({ ...expectedGeometry }),
      materialVoxels: snapshot.materialVoxels, removedVoxels: snapshot.removedVoxels,
    });
    preparedVoxelStates.set(prepared, { owner: this, chunks });
    return prepared;
  }

  importState(snapshot) {
    let prepared = snapshot;
    let data = prepared && typeof prepared === 'object' ? preparedVoxelStates.get(prepared) : null;
    if (!data) {
      prepared = this.validateState(snapshot);
      data = preparedVoxelStates.get(prepared);
    }
    if (data.owner !== this) throw new Error('体素断点校验结果属于另一份毛坯');

    // 新映射已在校验阶段完整构造；从这里开始只做不可失败的字段交换。
    const previousChunks = this.chunks;
    // 已校验的断点可以重复恢复。独立的记录只在发生写入时复制占用字节。
    this.chunks = new Map([...data.chunks].map(([key, chunk]) => [key, { ...chunk }]));
    this.restorationRevision++;
    this.materialVoxels = prepared.materialVoxels;
    this.removedVoxels = prepared.removedVoxels;
    this.cutSegments = 0;
    this.cutSamples = 0;
    const size = this.chunkSize, stride = size * size;
    for (const [key, base] of this.baseChunks) {
      const before = previousChunks.get(key), after = this.chunks.get(key);
      if (before === after || (before?.solid === base.solid && after?.solid === base.solid)) continue;
      let neighbors = 0;
      for (let i = 0; i < size * stride; i++) {
        if ((before?.data[i] || 0) === (after?.data[i] || 0)) continue;
        const boundary = voxelBoundary(i % size, Math.floor(i / size) % size, Math.floor(i / stride), size - 1);
        neighbors |= BOUNDARY_NEIGHBORS[boundary];
      }
      this.markChangedChunk(base.cx, base.cy, base.cz, neighbors);
    }
  }

  initializeStock() {
    const size = this.chunkSize;
    const solidBlock = new Uint8Array(size ** 3).fill(1);
    // 矩形毛坯同一截断尺寸的边界块也有完全相同的初始占用。
    const boxBlocks = new Map();
    const customMesh = this.shape === 'custom-mesh';
    const preformRows = this.shape === 'impeller-preform' ? meshStockRows(this.mesh, this) : null;
    const rows = preformRows || customMesh ? null : Array.from({ length: this.ny }, (_, y) => {
      if (this.shape !== 'cylinder') return { start: 0, end: this.nx };
      const py = -this.length / 2 + (y + .5) * this.resolution;
      const radius = Math.min(this.width, this.length) / 2;
      const halfWidth = Math.sqrt(Math.max(0, radius * radius - py * py));
      let start = Math.max(0, Math.ceil((this.width / 2 - halfWidth) / this.resolution - .5));
      let end = Math.min(this.nx, Math.floor((this.width / 2 + halfWidth) / this.resolution - .5) + 1);
      while (start < end && !this.insideStock(start, y, 0)) start++;
      while (start > 0 && this.insideStock(start - 1, y, 0)) start--;
      while (end > start && !this.insideStock(end - 1, y, 0)) end--;
      while (end < this.nx && this.insideStock(end, y, 0)) end++;
      return { start, end };
    });

    for (let cz = 0; cz < Math.ceil(this.nz / size); cz++) {
      const baseZ = cz * size, endZ = Math.min(this.nz, baseZ + size);
      // 薄板的 YZ 截面可能很大，按 Z 块取行，交点内存不随毛坯总高度增长。
      const meshRows = customMesh ? meshStockRows(this.mesh, this, baseZ, endZ) : preformRows;
      const firstMeshZ = customMesh ? baseZ : 0;
      for (let cy = 0; cy < Math.ceil(this.ny / size); cy++) {
        const baseY = cy * size, endY = Math.min(this.ny, baseY + size);
        for (let cx = 0; cx < Math.ceil(this.nx / size); cx++) {
          const baseX = cx * size, endX = Math.min(this.nx, baseX + size);
          if (this.shape === 'box') {
            const sx = endX - baseX, sy = endY - baseY, sz = endZ - baseZ;
            const solid = sx * sy * sz, extents = chunkKey(sx, sy, sz);
            let data = solid === size ** 3 ? solidBlock : boxBlocks.get(extents);
            if (!data) {
              data = new Uint8Array(size ** 3);
              for (let z = 0; z < sz; z++) for (let y = 0; y < sy; y++) {
                const offset = (z * size + y) * size;
                data.fill(1, offset, offset + sx);
              }
              boxBlocks.set(extents, data);
            }
            this.chunks.set(chunkKey(cx, cy, cz), { cx, cy, cz, data, solid, shared: true });
            this.materialVoxels += solid;
            continue;
          }
          const full = !meshRows && endX - baseX === size && endY - baseY === size && endZ - baseZ === size &&
            rows.slice(baseY, endY).every(row => row.start <= baseX && row.end >= endX);
          const data = full ? solidBlock : new Uint8Array(size ** 3);
          let solid = 0;
          if (full) {
            solid = size ** 3;
          } else {
            for (let z = baseZ; z < endZ; z++) for (let y = baseY; y < endY; y++) {
              const offset = ((z - baseZ) * size + y - baseY) * size;
              if (meshRows) {
                const ranges = meshRows[(z - firstMeshZ) * this.ny + y];
                for (let i = 0; i < ranges.length; i += 2) {
                  const start = Math.max(baseX, ranges[i]), end = Math.min(endX, ranges[i + 1]);
                  if (end <= start) continue;
                  data.fill(1, offset + start - baseX, offset + end - baseX);
                  solid += end - start;
                }
              } else {
                const row = rows[y];
                const start = Math.max(baseX, row.start), end = Math.min(endX, row.end);
                if (end <= start) continue;
                data.fill(1, offset + start - baseX, offset + end - baseX);
                solid += end - start;
              }
            }
          }
          if (!solid) continue;
          this.chunks.set(chunkKey(cx, cy, cz), { cx, cy, cz, data: solid === size ** 3 ? solidBlock : data, solid, shared: true });
          this.materialVoxels += solid;
        }
      }
    }
  }

  insideStock(x, y, z) {
    if (z < 0 || z >= this.nz || x < 0 || x >= this.nx || y < 0 || y >= this.ny) return false;
    if (this.shape === 'impeller-preform' || this.shape === 'custom-mesh') return this.isBaseSolidIndex(x, y, z);
    if (this.shape !== 'cylinder') return true;
    const px = -this.width / 2 + (x + .5) * this.resolution;
    const py = -this.length / 2 + (y + .5) * this.resolution;
    return px * px + py * py <= (Math.min(this.width, this.length) / 2) ** 2;
  }

  coordinate(x, y, z) {
    return [
      -this.width / 2 + (x + .5) * this.resolution,
      -this.length / 2 + (y + .5) * this.resolution,
      -this.depth + (z + .5) * this.resolution,
    ];
  }

  index(point) {
    const [x, y, z] = point;
    return [
      Math.floor((x + this.width / 2) / this.resolution),
      Math.floor((y + this.length / 2) / this.resolution),
      Math.floor((z + this.depth) / this.resolution),
    ];
  }

  localIndex(x, y, z) {
    const s = this.chunkSize;
    return ((z % s) * s + (y % s)) * s + (x % s);
  }

  chunkFor(x, y, z) {
    return this.chunks.get(chunkKey(Math.floor(x / this.chunkSize), Math.floor(y / this.chunkSize), Math.floor(z / this.chunkSize)));
  }

  ensureChunkForVoxel(x, y, z) {
    const cx = Math.floor(x / this.chunkSize), cy = Math.floor(y / this.chunkSize), cz = Math.floor(z / this.chunkSize);
    const key = chunkKey(cx, cy, cz);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = { cx, cy, cz, data: new Uint8Array(this.chunkSize ** 3), solid: 0 };
      this.chunks.set(key, chunk);
    }
    this.writableData(chunk);
    return chunk;
  }

  writableData(chunk) {
    // 完整块、毛坯基准和断点共用只读占用，首次切入时才分配当前块。
    if (chunk.shared) {
      chunk.data = chunk.data.slice();
      chunk.shared = false;
    }
    return chunk.data;
  }

  isSolidIndex(x, y, z) {
    if (x < 0 || y < 0 || z < 0 || x >= this.nx || y >= this.ny || z >= this.nz) return false;
    return !!this.chunkFor(x, y, z)?.data[this.localIndex(x, y, z)];
  }

  isSolidAt(point) {
    const index = this.index(point);
    return this.isSolidIndex(...index);
  }

  isBaseSolidIndex(x, y, z) {
    if (x < 0 || y < 0 || z < 0 || x >= this.nx || y >= this.ny || z >= this.nz) return false;
    const cx = Math.floor(x / this.chunkSize), cy = Math.floor(y / this.chunkSize), cz = Math.floor(z / this.chunkSize);
    const chunk = this.baseChunks?.get(chunkKey(cx, cy, cz));
    return !!chunk?.data[this.localIndex(x, y, z)];
  }

  markDirty(cx, cy, cz) {
    if (cx < 0 || cy < 0 || cz < 0 || cx >= this.chunkCounts[0] || cy >= this.chunkCounts[1] || cz >= this.chunkCounts[2]) return;
    this.dirtyChunks.add(chunkKey(cx, cy, cz));
  }

  markChangedChunk(cx, cy, cz, neighbors) {
    // 单个体素只影响同块和实际接触该体素的分块，包括棱边和角点。
    while (neighbors) {
      const bit = 31 - Math.clz32(neighbors & -neighbors);
      neighbors &= neighbors - 1;
      const [dx, dy, dz] = NEIGHBOR_OFFSETS[bit];
      this.markDirty(cx + dx, cy + dy, cz + dz);
    }
  }

  markVoxelDirty(x, y, z) {
    const size = this.chunkSize;
    const boundary = voxelBoundary(x % size, y % size, z % size, size - 1);
    this.markChangedChunk(Math.floor(x / size), Math.floor(y / size), Math.floor(z / size), BOUNDARY_NEIGHBORS[boundary]);
  }

  markAllDirty() {
    for (const chunk of this.chunks.values()) this.markDirty(chunk.cx, chunk.cy, chunk.cz);
  }

  removeIndex(x, y, z) {
    if (!this.isSolidIndex(x, y, z)) return false;
    const chunk = this.chunkFor(x, y, z);
    const index = this.localIndex(x, y, z);
    this.writableData(chunk)[index] = 0;
    chunk.solid = Math.max(0, chunk.solid - 1);
    this.removedVoxels++;
    this.materialVoxels--;
    this.markVoxelDirty(x, y, z);
    return true;
  }

  toolProfile(point, axis, geometry = {}) {
    const [dx, dy, dz] = sub(point, geometry.tip || point);
    const [ax, ay, az] = normalize(axis);
    return cutterContains(dx, dy, dz, ax, ay, az, dx * ax + dy * ay + dz * az, cutterProfile(geometry));
  }

  removeToolAt(tip, axis, geometry = {}) {
    return this.removeCutter(...tip, ...normalize(axis), cutterProfile(geometry));
  }

  removeCutter(tx, ty, tz, ax, ay, az, profile) {
    const size = this.chunkSize, stride = size * size, step = this.resolution;
    const endX = tx + ax * profile.reach, endY = ty + ay * profile.reach, endZ = tz + az * profile.reach;
    const originX = -this.width / 2, originY = -this.length / 2, originZ = -this.depth;
    const bound = profile.boundRadius;
    const sweepMinX = Math.min(tx, endX) - bound, sweepMaxX = Math.max(tx, endX) + bound;
    const sweepMinY = Math.min(ty, endY) - bound, sweepMaxY = Math.max(ty, endY) + bound;
    const sweepMinZ = Math.min(tz, endZ) - bound, sweepMaxZ = Math.max(tz, endZ) + bound;
    const stockMaxX = originX + this.nx * step, stockMaxY = originY + this.ny * step, stockMaxZ = originZ + this.nz * step;
    if (sweepMaxX < originX || sweepMinX > stockMaxX ||
        sweepMaxY < originY || sweepMinY > stockMaxY ||
        sweepMaxZ < originZ || sweepMinZ > stockMaxZ) return false;
    const minX = clamp(Math.floor((Math.min(tx, endX) - bound - originX) / step), 0, this.nx - 1);
    const minY = clamp(Math.floor((Math.min(ty, endY) - bound - originY) / step), 0, this.ny - 1);
    const minZ = clamp(Math.floor((Math.min(tz, endZ) - bound - originZ) / step), 0, this.nz - 1);
    const maxX = clamp(Math.ceil((Math.max(tx, endX) + bound - originX) / step), 0, this.nx - 1);
    const maxY = clamp(Math.ceil((Math.max(ty, endY) + bound - originY) / step), 0, this.ny - 1);
    const maxZ = clamp(Math.ceil((Math.max(tz, endZ) + bound - originZ) / step), 0, this.nz - 1);
    let removed = 0;
    for (let cz = Math.floor(minZ / size); cz <= Math.floor(maxZ / size); cz++) {
      const baseZ = cz * size;
      for (let cy = Math.floor(minY / size); cy <= Math.floor(maxY / size); cy++) {
        const baseY = cy * size;
        for (let cx = Math.floor(minX / size); cx <= Math.floor(maxX / size); cx++) {
          const key = chunkKey(cx, cy, cz), chunk = this.chunks.get(key);
          if (!chunk?.solid) continue;
          const baseX = cx * size;
          let data = chunk.data;
          let cut = 0, neighbors = 0;
          // 块内连续读取占用，汇总边界标记，块内部的切削不会令相邻块失效。
          for (let z = Math.max(minZ, baseZ); z <= Math.min(maxZ, baseZ + size - 1); z++) {
            const localZ = z - baseZ, dz = originZ + (z + .5) * step - tz;
            for (let y = Math.max(minY, baseY); y <= Math.min(maxY, baseY + size - 1); y++) {
              const localY = y - baseY, dy = originY + (y + .5) * step - ty;
              const row = localZ * stride + localY * size;
              for (let x = Math.max(minX, baseX); x <= Math.min(maxX, baseX + size - 1); x++) {
                const localX = x - baseX, index = row + localX;
                if (data[index] === 0) continue;
                const dx = originX + (x + .5) * step - tx;
                const axial = dx * ax + dy * ay + dz * az;
                if (!cutterContains(dx, dy, dz, ax, ay, az, axial, profile)) continue;
                if (!cut) data = this.writableData(chunk);
                data[index] = 0;
                cut++;
                neighbors |= BOUNDARY_NEIGHBORS[voxelBoundary(localX, localY, localZ, size - 1)];
              }
            }
          }
          if (!cut) continue;
          chunk.solid -= cut;
          removed += cut;
          this.markChangedChunk(cx, cy, cz, neighbors);
          // 空块从稀疏索引中释放；脏块队列仍保留该键以删除显示网格。
          if (chunk.solid === 0) this.chunks.delete(key);
        }
      }
    }
    this.removedVoxels += removed;
    this.materialVoxels -= removed;
    return removed > 0;
  }

  visitSegmentSamples(start, end, geometry, visit) {
    const p0 = start.p || start;
    const p1 = end.p || end;
    const axis0 = start.axis || [0, 0, 1], axis1 = end.axis || [0, 0, 1];
    const profile = cutterProfile(geometry);
    // 顺轨迹裁掉整把刀都在网格外的区间；跨度特别长的进给无需细分所有空走位置。
    const reach = Math.hypot(profile.reach, profile.boundRadius);
    const fractions = clippedSegmentFractions(p0, p1, this, reach);
    if (!fractions) return 0;
    const [firstFraction, lastFraction] = fractions;
    const clippedStart = p0.map((value, axis) => lerp(value, p1[axis], firstFraction));
    const clippedEnd = p0.map((value, axis) => lerp(value, p1[axis], lastFraction));
    const distance = Math.hypot(...sub(clippedEnd, clippedStart));
    const from = new Vector3(...normalize(axis0)), to = new Vector3(...normalize(axis1));
    const rotation = new Quaternion().setFromUnitVectors(from, to);
    const fullAngle = 2 * Math.acos(clamp(rotation.w, -1, 1));
    const angle = fullAngle * (lastFraction - firstFraction);
    const maximumTravel = this.resolution / 2;
    const steps = Math.max(1, Math.ceil((distance + angle * reach) / maximumTravel));
    const direction = from.clone(), currentRotation = new Quaternion();
    for (let i = 0; i <= steps; i++) {
      const t = lerp(firstFraction, lastFraction, i / steps);
      if (fullAngle > 0) direction.copy(from).applyQuaternion(currentRotation.identity().slerp(rotation, t));
      // 端点沿用输入方向，保持相邻程序段的共享刀位一致。
      const axis = t === 1 ? to : direction;
      visit(lerp(p0[0], p1[0], t), lerp(p0[1], p1[1], t), lerp(p0[2], p1[2], t), axis.x, axis.y, axis.z, profile);
    }
    return steps + 1;
  }

  cutSegment(start, end, geometry = {}) {
    let changed = false;
    this.cutSamples += this.visitSegmentSamples(start, end, geometry, (tx, ty, tz, ax, ay, az, profile) => {
      changed = this.removeCutter(tx, ty, tz, ax, ay, az, profile) || changed;
    });
    this.cutSegments++;
    return changed;
  }

  applyRemovalMasks(masks, { cutSegments, cutSamples }) {
    const size = this.chunkSize;
    const stride = size * size;
    const recordSize = 3 + size * stride / 32;
    let removed = 0;
    // 以当前占用为准提交 GPU 计算的并集，同时保留 CPU 的体积和脏块统计。
    for (let row = 0; row < masks.length; row += recordSize) {
      const cx = masks[row], cy = masks[row + 1], cz = masks[row + 2];
      const key = chunkKey(cx, cy, cz);
      const chunk = this.chunks.get(key);
      if (!chunk?.solid) continue;
      let data = chunk.data;
      let cut = 0, neighbors = 0;
      for (let word = 3; word < recordSize; word++) {
        let bits = masks[row + word];
        const base = (word - 3) * 32;
        while (bits) {
          const index = base + 31 - Math.clz32(bits & -bits);
          bits &= bits - 1;
          if (!data[index]) continue;
          if (!cut) data = this.writableData(chunk);
          data[index] = 0;
          cut++;
          const x = index % size, y = Math.floor(index / size) % size, z = Math.floor(index / stride);
          neighbors |= BOUNDARY_NEIGHBORS[voxelBoundary(x, y, z, size - 1)];
        }
      }
      if (!cut) continue;
      chunk.solid -= cut;
      removed += cut;
      this.markChangedChunk(cx, cy, cz, neighbors);
      if (!chunk.solid) this.chunks.delete(key);
    }
    this.removedVoxels += removed;
    this.materialVoxels -= removed;
    this.cutSegments += cutSegments;
    this.cutSamples += cutSamples;
    return removed > 0;
  }

  consumeDirtyChunks(limit = Infinity) {
    const maximum = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : Infinity;
    const dirty = [];
    while (dirty.length < maximum) {
      const update = this.consumeNextDirtyChunk();
      if (!update) break;
      dirty.push(update);
    }
    return dirty;
  }

  consumeNextDirtyChunk() {
    const next = this.dirtyChunks.values().next();
    if (next.done) return null;
    const key = next.value;
    this.dirtyChunks.delete(key);
    return { key, geometry: this.chunkGeometry(key, { smoothNormals: this.smoothNormals }) };
  }

  chunkGeometry(key, { smoothNormals = this.smoothNormals } = {}) {
    const chunk = this.chunks.get(key);
    if (!chunk || chunk.solid === 0) return null;
    return smoothNormals ? this.smoothChunkGeometry(chunk) : this.greedyChunkGeometry(chunk);
  }

  smoothChunkGeometry(chunk) {
    const size = this.chunkSize;
    const stride = size * size, full = stride * size;
    if (chunk.solid === full && DIRECTIONS.every(([dx, dy, dz]) =>
      this.chunks.get(chunkKey(chunk.cx + dx, chunk.cy + dy, chunk.cz + dz))?.solid === full)) return null;
    const starts = [chunk.cx * size, chunk.cy * size, chunk.cz * size];
    const ends = [this.nx, this.ny, this.nz].map((count, axis) => Math.min(count, starts[axis] + size));
    const mins = starts.map(start => start - 1);
    const dims = ends.map((end, axis) => end - mins[axis] + 1);
    const [nx, ny, nz] = dims;
    const slice = nx * ny, strides = [1, nx, slice];
    const occupancy = new Uint8Array(slice * nz);

    // 先逐行复制一圈相邻样本。Surface Nets 遍历网格时不再进行分块查询。
    for (const [dx, dy, dz] of NEIGHBOR_OFFSETS) {
      const cx = chunk.cx + dx, cy = chunk.cy + dy, cz = chunk.cz + dz;
      const neighbor = this.chunks.get(chunkKey(cx, cy, cz));
      if (!neighbor?.solid) continue;
      const x0 = cx * size, y0 = cy * size, z0 = cz * size;
      const lx = Math.max(x0, mins[0]), hx = Math.min(x0 + size - 1, ends[0]);
      for (let z = Math.max(z0, mins[2]); z <= Math.min(z0 + size - 1, ends[2]); z++) {
        for (let y = Math.max(y0, mins[1]); y <= Math.min(y0 + size - 1, ends[1]); y++) {
          const destination = (z - mins[2]) * slice + (y - mins[1]) * nx + lx - mins[0];
          const source = (z - z0) * stride + (y - y0) * size + lx - x0;
          const length = hx - lx + 1;
          if (neighbor.solid === full) occupancy.fill(1, destination, destination + length);
          else occupancy.set(neighbor.data.subarray(source, source + length), destination);
        }
      }
    }
    const surface = surfaceNet(dims, (x, y, z) => 1 - 2 * occupancy[z * slice + y * nx + x], [[0, 0, 0], dims]);
    if (!surface.cells.length) return null;
    const positions = [], normals = [], indices = [], cutFaces = [];
    const origins = [-this.width / 2, -this.length / 2, -this.depth];
    const resolution = this.resolution;
    const cells = surface.positions.map(point => point.map(Math.floor));
    const cornerOffsets = CUBE_CORNERS.map(([x, y, z]) => z * slice + y * nx + x);
    const vertexGroups = [];
    const midpoints = new Map();
    const addVertex = (x, y, z, normal, cut) => {
      const index = positions.length / 3;
      positions.push(origins[0] + (mins[0] + x + .5) * resolution,
        origins[1] + (mins[1] + y + .5) * resolution,
        origins[2] + (mins[2] + z + .5) * resolution);
      normals.push(...normal);
      cutFaces.push(cut);
      return index;
    };
    const vertexIndex = (id, x, y, z, axis, cut) => {
      const [cx, cy, cz] = cells[id];
      let vertex = vertexGroups[id];
      if (!vertex) {
        const base = cz * slice + cy * nx + cx;
        let mask = 0;
        for (let i = 0; i < 8; i++) mask |= occupancy[base + cornerOffsets[i]] << i;
        vertex = vertexGroups[id] = { ...SURFACE_CASES[mask], indices: [] };
      }
      const corner = (x - cx) + 2 * (y - cy) + 4 * (z - cz);
      const group = vertex.groups[EDGE_IDS[corner][corner | (1 << axis)]];
      const key = group * 2 + cut;
      if (vertex.indices[key] !== undefined) return vertex.indices[key];
      const { point, normal } = vertex.vertices[group];
      const index = addVertex(cx + point[0], cy + point[1], cz + point[2], normal, cut);
      vertex.indices[key] = index;
      return index;
    };
    const appendTriangle = (a, b, c) => {
      // 局部梯度可能在歧义小格内与三角面反向。此时该顶点采用外侧面法线。
      const ai = a * 3, bi = b * 3, ci = c * 3;
      const abx = positions[bi] - positions[ai], aby = positions[bi + 1] - positions[ai + 1], abz = positions[bi + 2] - positions[ai + 2];
      const acx = positions[ci] - positions[ai], acy = positions[ci + 1] - positions[ai + 1], acz = positions[ci + 2] - positions[ai + 2];
      const fx = aby * acz - abz * acy, fy = abz * acx - abx * acz, fz = abx * acy - aby * acx;
      let magnitude = 0;
      for (const index of [a, b, c]) {
        const i = index * 3;
        if (normals[i] * fx + normals[i + 1] * fy + normals[i + 2] * fz > 0 || !(fx || fy || fz)) {
          indices.push(index);
          continue;
        }
        if (!magnitude) magnitude = Math.hypot(fx, fy, fz);
        indices.push(positions.length / 3);
        positions.push(positions[i], positions[i + 1], positions[i + 2]);
        normals.push(fx / magnitude, fy / magnitude, fz / magnitude);
        cutFaces.push(cutFaces[index]);
      }
    };

    const splitSharedEdge = (a, b, point, axis, address, solidAtStart, solid, cut) => {
      const left = cells[a], right = cells[b];
      const faceAxis = left[0] !== right[0] ? 0 : left[1] !== right[1] ? 1 : 2;
      const crossAxis = 3 - axis - faceAxis;
      const direction = point[crossAxis] === left[crossAxis] ? 1 : -1;
      const shift = direction * strides[crossAxis];
      if (occupancy[address] === occupancy[address + shift] ||
          occupancy[address + strides[axis]] === occupancy[address + strides[axis] + shift]) return -1;
      // 同一棋盘格面可有两条连接同一顶点对的边。每对交点用独立的中点，避免四面共用一边。
      const middle = [...solid], normal = [0, 0, 0];
      normal[axis] = solidAtStart ? 1 : -1;
      normal[crossAxis] = direction;
      middle[axis] += normal[axis] * .25;
      middle[crossAxis] += direction * .25;
      const key = middle.join(',') + ',' + cut;
      if (!midpoints.has(key)) midpoints.set(key, addVertex(...middle, normalize(normal), cut));
      return midpoints.get(key);
    };

    for (let i = 0; i < surface.cells.length; i += 2) {
      // 插件按一条穿越等值面的网格边输出两个相邻三角形。首三角的首顶点所在小格是该边的起点。
      const [first, second, third] = surface.cells[i];
      const [x, y, z] = cells[first], left = cells[second], right = cells[third];
      const axis = x === left[0] && x === right[0] ? 0 : y === left[1] && y === right[1] ? 1 : 2;
      const address = z * slice + y * nx + x;
      const solidAtStart = occupancy[address] === 1;
      const sx = x + Number(!solidAtStart && axis === 0), sy = y + Number(!solidAtStart && axis === 1), sz = z + Number(!solidAtStart && axis === 2);
      if (sx <= 0 || sy <= 0 || sz <= 0 || sx >= nx - 1 || sy >= ny - 1 || sz >= nz - 1) continue;
      // 每条边只由其中的实体端所在分块发出。另一端用于查询原毛坯，保留切削面颜色。
      const air = [x + mins[0], y + mins[1], z + mins[2]];
      if (solidAtStart) air[axis]++;
      const cut = Number(this.isBaseSolidIndex(...air));
      const [a, b, c] = surface.cells[i + 1];
      const quad = [first, second, c, third];
      const vertices = quad.map(id => vertexIndex(id, x, y, z, axis, cut));
      const polygon = [];
      for (let edge = 0; edge < 4; edge++) {
        const midpoint = splitSharedEdge(quad[edge], quad[(edge + 1) % 4], cells[first], axis, address, solidAtStart, [sx, sy, sz], cut);
        polygon.push(vertices[edge]);
        if (midpoint !== -1) polygon.push(midpoint);
      }
      if (polygon.length === 4) {
        appendTriangle(vertices[0], vertices[1], vertices[3]);
        appendTriangle(vertices[3], vertices[1], vertices[2]);
      } else {
        const center = positions.length / 3;
        const point = [0, 0, 0], normal = [0, 0, 0];
        for (const index of polygon) for (let dimension = 0; dimension < 3; dimension++) {
          point[dimension] += positions[index * 3 + dimension] / polygon.length;
          normal[dimension] += normals[index * 3 + dimension];
        }
        positions.push(...point);
        normals.push(...normalize(normal));
        cutFaces.push(cut);
        for (let edge = 0; edge < polygon.length; edge++) appendTriangle(polygon[edge], polygon[(edge + 1) % polygon.length], center);
      }
    }
    return indices.length ? { positions, normals, indices, cutFaces } : null;
  }

  greedyChunkGeometry(chunk) {
    const size = this.chunkSize;
    const fullChunk = size ** 3;
    if (chunk.solid === fullChunk && DIRECTIONS.every(([dx, dy, dz]) =>
      this.chunks.get(chunkKey(chunk.cx + dx, chunk.cy + dy, chunk.cz + dz))?.solid === fullChunk)) return null;
    const positions = [], normals = [], indices = [], cutFaces = [];
    const stride = size * size;
    const startX = chunk.cx * size, startY = chunk.cy * size, startZ = chunk.cz * size;
    const endX = Math.min(this.nx, startX + size), endY = Math.min(this.ny, startY + size), endZ = Math.min(this.nz, startZ + size);
    const ranges = [[startX, endX], [startY, endY], [startZ, endZ]];
    const origins = [-this.width / 2, -this.length / 2, -this.depth];
    const addQuad = (axis, sign, plane, uAxis, vAxis, u0, u1, v0, v1, isCutFace) => {
      const lower = [0, 0, 0], upper = [0, 0, 0];
      lower[uAxis] = origins[uAxis] + (ranges[uAxis][0] + u0) * this.resolution;
      upper[uAxis] = origins[uAxis] + (ranges[uAxis][0] + u1 + 1) * this.resolution;
      lower[vAxis] = origins[vAxis] + (ranges[vAxis][0] + v0) * this.resolution;
      upper[vAxis] = origins[vAxis] + (ranges[vAxis][0] + v1 + 1) * this.resolution;
      const planeValue = origins[axis] + (plane + (sign > 0 ? 1 : 0)) * this.resolution;
      const corners = [];
      for (const [u, v] of [[lower[uAxis], lower[vAxis]], [upper[uAxis], lower[vAxis]], [upper[uAxis], upper[vAxis]], [lower[uAxis], upper[vAxis]]]) {
        const point = [0, 0, 0]; point[axis] = planeValue; point[uAxis] = u; point[vAxis] = v; corners.push(point);
      }
      // x×z 指向 -Y，其余两个主平面按 u×v 为正；统一三角形绕序以保持外法向。
      const orientation = axis === 1 ? -1 : 1;
      if (sign * orientation < 0) [corners[1], corners[3]] = [corners[3], corners[1]];
      const normal = [0, 0, 0]; normal[axis] = sign;
      const offset = positions.length / 3;
      for (const point of corners) {
        positions.push(point[0], point[1], point[2]);
        normals.push(...normal);
      }
      indices.push(offset, offset + 1, offset + 2, offset, offset + 2, offset + 3);
      cutFaces.push(isCutFace ? 1 : 0, isCutFace ? 1 : 0, isCutFace ? 1 : 0, isCutFace ? 1 : 0);
    };
    const faceAxes = [[1, 2], [0, 2], [0, 1]];
    for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
      const [uAxis, vAxis] = faceAxes[axis];
      const uLength = ranges[uAxis][1] - ranges[uAxis][0], vLength = ranges[vAxis][1] - ranges[vAxis][0];
      const mask = new Uint8Array(uLength * vLength);
      for (let plane = ranges[axis][0]; plane < ranges[axis][1]; plane++) {
        mask.fill(0);
        for (let v = 0; v < vLength; v++) for (let u = 0; u < uLength; u++) {
          const x = axis === 0 ? plane : uAxis === 0 ? startX + u : startX + v;
          const y = axis === 1 ? plane : uAxis === 1 ? startY + u : startY + v;
          const z = axis === 2 ? plane : uAxis === 2 ? startZ + u : startZ + v;
          const localX = x - startX, localY = y - startY, localZ = z - startZ;
          const localIndex = (localZ * size + localY) * size + localX;
          if (!chunk.data[localIndex]) continue;
          const nextX = x + (axis === 0 ? sign : 0);
          const nextY = y + (axis === 1 ? sign : 0);
          const nextZ = z + (axis === 2 ? sign : 0);
          const inStock = nextX >= 0 && nextY >= 0 && nextZ >= 0 && nextX < this.nx && nextY < this.ny && nextZ < this.nz;
          const inChunk = inStock && Math.floor(nextX / size) === chunk.cx && Math.floor(nextY / size) === chunk.cy && Math.floor(nextZ / size) === chunk.cz;
          const neighborIndex = localIndex + sign * (axis === 0 ? 1 : axis === 1 ? size : stride);
          const neighborSolid = inChunk ? !!chunk.data[neighborIndex] : inStock && this.isSolidIndex(nextX, nextY, nextZ);
          if (!neighborSolid) mask[v * uLength + u] = inStock && this.isBaseSolidIndex(nextX, nextY, nextZ) ? 2 : 1;
        }
        for (let v = 0; v < vLength; v++) for (let u = 0; u < uLength; u++) {
          const cell = v * uLength + u;
          if (!mask[cell]) continue;
          const faceKind = mask[cell];
          let width = 1;
          while (u + width < uLength && mask[cell + width] === faceKind) width++;
          let height = 1;
          outer: while (v + height < vLength) {
            const row = (v + height) * uLength + u;
            for (let x = 0; x < width; x++) if (mask[row + x] !== faceKind) break outer;
            height++;
          }
          addQuad(axis, sign, plane, uAxis, vAxis, u, u + width - 1, v, v + height - 1, faceKind === 2);
          for (let y = 0; y < height; y++) mask.fill(0, (v + y) * uLength + u, (v + y) * uLength + u + width);
        }
      }
    }
    return positions.length ? { positions, normals, indices, cutFaces } : null;
  }

  stats() {
    return {
      resolutionMm: this.resolution,
      chunkSize: this.chunkSize,
      chunks: this.chunks.size,
      removedVoxels: this.removedVoxels,
      removedVolumeMm3: this.removedVoxels * this.resolution ** 3,
      cutSegments: this.cutSegments,
      cutSamples: this.cutSamples,
      materialVoxels: this.materialVoxels,
      dirtyChunks: this.dirtyChunks.size,
    };
  }
}

export const voxelToolGeometry = Object.freeze({
  shape: 'flat', radius: 1, cornerRadius: 0, ballRadius: 1, taperAngle: 0, cuttingLength: 35,
});
