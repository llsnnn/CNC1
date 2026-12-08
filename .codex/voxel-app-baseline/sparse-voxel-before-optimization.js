// 日期：2026-11-19；执行者：Codex。
//
// 稀疏分块体素材料内核。数据按 16^3 分块保存，只为仍包含材料的分配块
// 建立 Uint8Array；刀具扫掠只访问扫掠包围盒内的体素。Three.js 负责显示，
// 本模块只负责材料占用、刀具求差和局部网格数据，便于无 WebGL 单元测试。

const DIRECTIONS = [
  [-1, 0, 0, 0], [1, 0, 0, 1],
  [0, -1, 0, 2], [0, 1, 0, 3],
  [0, 0, -1, 4], [0, 0, 1, 5],
];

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
function add(left, right) { return left.map((value, index) => value + right[index]); }
function scale(vector, amount) { return vector.map(value => value * amount); }

function interpolateAxis(left, right, t) {
  return normalize(left.map((value, index) => lerp(value, right[index], t)));
}

function chunkKey(cx, cy, cz) { return `${cx},${cy},${cz}`; }

export class SparseVoxelStock {
  constructor({ width, length, depth, resolution = 1, chunkSize = 16, shape = 'box' } = {}) {
    if (![width, length, depth, resolution].every(finite) || width <= 0 || length <= 0 || depth <= 0 || resolution <= 0) {
      throw new Error('稀疏体素毛坯尺寸和分辨率必须为正数');
    }
    this.width = Number(width);
    this.length = Number(length);
    this.depth = Number(depth);
    this.resolution = Number(resolution);
    this.chunkSize = Math.max(4, Math.floor(Number(chunkSize) || 16));
    this.shape = shape === 'cylinder' ? 'cylinder' : 'box';
    this.nx = Math.ceil(this.width / this.resolution);
    this.ny = Math.ceil(this.length / this.resolution);
    this.nz = Math.ceil(this.depth / this.resolution);
    this.chunks = new Map();
    this.dirtyChunks = new Set();
    this.removedVoxels = 0;
    this.cutSegments = 0;
    this.cutSamples = 0;
    this.reset();
  }

  reset() {
    this.chunks.clear();
    this.dirtyChunks.clear();
    this.removedVoxels = 0;
    this.cutSegments = 0;
    this.cutSamples = 0;
    for (let z = 0; z < this.nz; z++) {
      for (let y = 0; y < this.ny; y++) {
        for (let x = 0; x < this.nx; x++) {
          if (!this.insideStock(x, y, z)) continue;
          const chunk = this.ensureChunkForVoxel(x, y, z);
          const index = this.localIndex(x, y, z);
          if (!chunk.data[index]) { chunk.data[index] = 1; chunk.solid++; }
        }
      }
    }
    this.markAllDirty();
  }

  insideStock(x, y, z) {
    if (z < 0 || z >= this.nz || x < 0 || x >= this.nx || y < 0 || y >= this.ny) return false;
    if (this.shape !== 'cylinder') return true;
    const px = this.coordinate(x, y, z)[0];
    const py = this.coordinate(x, y, z)[1];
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
    return chunk;
  }

  isSolidIndex(x, y, z) {
    if (x < 0 || y < 0 || z < 0 || x >= this.nx || y >= this.ny || z >= this.nz) return false;
    return !!this.chunkFor(x, y, z)?.data[this.localIndex(x, y, z)];
  }

  isSolidAt(point) {
    const index = this.index(point);
    return this.isSolidIndex(...index);
  }

  markDirty(cx, cy, cz) {
    if (cx < 0 || cy < 0 || cz < 0) return;
    this.dirtyChunks.add(chunkKey(cx, cy, cz));
  }

  markVoxelDirty(x, y, z) {
    const cx = Math.floor(x / this.chunkSize), cy = Math.floor(y / this.chunkSize), cz = Math.floor(z / this.chunkSize);
    this.markDirty(cx, cy, cz);
    for (const [dx, dy, dz] of DIRECTIONS) this.markDirty(cx + dx, cy + dy, cz + dz);
  }

  markAllDirty() {
    for (const chunk of this.chunks.values()) this.markDirty(chunk.cx, chunk.cy, chunk.cz);
  }

  removeIndex(x, y, z) {
    if (!this.isSolidIndex(x, y, z)) return false;
    const chunk = this.chunkFor(x, y, z);
    const index = this.localIndex(x, y, z);
    chunk.data[index] = 0;
    chunk.solid = Math.max(0, chunk.solid - 1);
    this.removedVoxels++;
    this.markVoxelDirty(x, y, z);
    return true;
  }

  toolProfile(point, axis, geometry = {}) {
    const shape = geometry.shape || 'flat';
    const radius = Math.max(.001, Number(geometry.radius) || 1);
    const cornerRadius = clamp(Number(geometry.cornerRadius) || radius, .001, radius);
    const ballRadius = Math.max(.001, Number(geometry.ballRadius) || radius);
    const taperAngle = Math.max(0, Math.min(45, Number(geometry.taperAngle) || 0)) * Math.PI / 180;
    const cuttingLength = Math.max(radius, Number(geometry.cuttingLength) || 35);
    const delta = sub(point, geometry.tip || point);
    const axial = dot(delta, axis);
    const radialSquared = Math.max(0, dot(delta, delta) - axial * axial);
    const radial = Math.sqrt(radialSquared);
    if (shape === 'ball') {
      const centre = add(geometry.tip || point, scale(axis, ballRadius));
      return Math.hypot(...sub(point, centre)) <= ballRadius + this.resolution * .55;
    }
    if (shape === 'taper-ball') {
      if (axial < -this.resolution * .55 || axial <= ballRadius) {
        return Math.hypot(...sub(point, add(geometry.tip || point, scale(axis, ballRadius)))) <= ballRadius + this.resolution * .55;
      }
      if (axial > cuttingLength + this.resolution * .55) return false;
      return radial <= ballRadius + Math.tan(taperAngle) * (axial - ballRadius) + this.resolution * .55;
    }
    if (shape === 'bull') {
      if (axial < -this.resolution * .55 || axial > cuttingLength + this.resolution * .55) return false;
      const flatRadius = Math.max(0, radius - cornerRadius);
      const profile = axial < cornerRadius
        ? flatRadius + Math.sqrt(Math.max(0, cornerRadius ** 2 - (cornerRadius - axial) ** 2))
        : radius;
      return radial <= profile + this.resolution * .55;
    }
    return axial >= -this.resolution * .55 && axial <= cuttingLength + this.resolution * .55 && radial <= radius + this.resolution * .55;
  }

  removeToolAt(tip, axis, geometry = {}) {
    axis = normalize(axis);
    const shape = geometry.shape || 'flat';
    const radius = Math.max(.001, Number(geometry.radius) || Number(geometry.ballRadius) || 1);
    const ballRadius = Math.max(.001, Number(geometry.ballRadius) || radius);
    const length = Math.max(radius, Number(geometry.cuttingLength) || 35);
    const reach = shape === 'ball' ? ballRadius : shape === 'taper-ball' ? Math.max(ballRadius, length) : length;
    const end = add(tip, scale(axis, reach));
    const extent = Math.max(radius, ballRadius);
    const expanded = [extent, extent, extent];
    const min = [0, 0, 0], max = [this.nx - 1, this.ny - 1, this.nz - 1];
    for (let i = 0; i < 3; i++) {
      min[i] = clamp(Math.floor((Math.min(tip[i], end[i]) - expanded[i] + [this.width / 2, this.length / 2, this.depth][i]) / this.resolution), 0, max[i]);
      max[i] = clamp(Math.ceil((Math.max(tip[i], end[i]) + expanded[i] + [this.width / 2, this.length / 2, this.depth][i]) / this.resolution), 0, max[i]);
    }
    let changed = false;
    for (let z = min[2]; z <= max[2]; z++) for (let y = min[1]; y <= max[1]; y++) for (let x = min[0]; x <= max[0]; x++) {
      if (!this.isSolidIndex(x, y, z)) continue;
      const point = this.coordinate(x, y, z);
      if (this.toolProfile(point, axis, { ...geometry, tip })) changed = this.removeIndex(x, y, z) || changed;
    }
    return changed;
  }

  cutSegment(start, end, geometry = {}) {
    const p0 = start.p || start;
    const p1 = end.p || end;
    const distance = Math.hypot(...sub(p1, p0));
    const angle = Math.acos(clamp(dot(normalize(start.axis || [0, 0, 1]), normalize(end.axis || [0, 0, 1])), -1, 1));
    const steps = Math.max(1, Math.min(256, Math.ceil(distance / Math.max(.25, this.resolution * .65)) + Math.ceil(angle * 3)));
    let changed = false;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const tip = p0.map((value, index) => lerp(value, p1[index], t));
      const axis = interpolateAxis(start.axis || [0, 0, 1], end.axis || [0, 0, 1], t);
      changed = this.removeToolAt(tip, axis, geometry) || changed;
      this.cutSamples++;
    }
    this.cutSegments++;
    return changed;
  }

  consumeDirtyChunks() {
    const dirty = [...this.dirtyChunks];
    this.dirtyChunks.clear();
    return dirty.map(key => ({ key, geometry: this.chunkGeometry(key) }));
  }

  chunkGeometry(key) {
    const chunk = this.chunks.get(key);
    if (!chunk || chunk.solid === 0) return null;
    const positions = [], normals = [], indices = [];
    const addFace = (x, y, z, direction) => {
      const h = this.resolution / 2;
      const base = this.coordinate(x, y, z);
      const corners = [
        [[-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h]],
        [[h, -h, -h], [h, h, -h], [h, h, h], [h, -h, h]],
        [[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]],
        [[-h, h, -h], [-h, h, h], [h, h, h], [h, h, -h]],
        [[-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]],
        [[-h, -h, -h], [-h, h, -h], [h, h, -h], [h, -h, -h]],
      ][direction[3]];
      const normal = [direction[0], direction[1], direction[2]];
      const offset = positions.length / 3;
      for (const corner of corners) { positions.push(base[0] + corner[0], base[1] + corner[1], base[2] + corner[2]); normals.push(...normal); }
      indices.push(offset, offset + 1, offset + 2, offset, offset + 2, offset + 3);
    };
    const startX = chunk.cx * this.chunkSize, startY = chunk.cy * this.chunkSize, startZ = chunk.cz * this.chunkSize;
    const endX = Math.min(this.nx, startX + this.chunkSize), endY = Math.min(this.ny, startY + this.chunkSize), endZ = Math.min(this.nz, startZ + this.chunkSize);
    for (let z = startZ; z < endZ; z++) for (let y = startY; y < endY; y++) for (let x = startX; x < endX; x++) {
      if (!this.isSolidIndex(x, y, z)) continue;
      for (const direction of DIRECTIONS) if (!this.isSolidIndex(x + direction[0], y + direction[1], z + direction[2])) addFace(x, y, z, direction);
    }
    return positions.length ? { positions, normals, indices } : null;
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
      materialVoxels: [...this.chunks.values()].reduce((sum, chunk) => sum + chunk.solid, 0),
      dirtyChunks: this.dirtyChunks.size,
    };
  }
}

export const voxelToolGeometry = Object.freeze({
  shape: 'flat', radius: 1, cornerRadius: 0, ballRadius: 1, taperAngle: 0, cuttingLength: 35,
});
