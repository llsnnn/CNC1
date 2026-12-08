// 日期：2026-11-23；执行者：Codex。只在当前姿态的包围盒重合时构建三角网格索引。
import { DoubleSide, Matrix4, Ray, Vector3 } from 'three';
import { MeshBVH } from './node_modules/three-mesh-bvh/build/index.module.js';

const topologies = new WeakMap();
const directions = [[1, .34457, .62981], [-.24719, 1, .78231], [.81793, -.52967, 1]]
  .map(xyz => new Vector3(...xyz).normalize());

function topology(geometry) {
  if (topologies.has(geometry)) return topologies.get(geometry);
  const positions = geometry.getAttribute('position'), ids = new Map(), representatives = [], parents = [], edges = new Map();
  const vertex = new Uint32Array(positions.count);
  // 用原始浮点坐标合并面缝处的重复顶点。不同坐标保留，避免人为封闭 CAD 裂缝。
  for (let i = 0; i < positions.count; i++) {
    const xyz = new Vector3().fromBufferAttribute(positions, i), key = xyz.toArray().join(',');
    if (!ids.has(key)) {
      const next = representatives.length;
      ids.set(key, next); representatives.push(xyz); parents.push(next);
    }
    vertex[i] = ids.get(key);
  }
  const root = i => {
    while (i !== parents[i]) { parents[i] = parents[parents[i]]; i = parents[i]; }
    return i;
  };
  const count = geometry.index?.count ?? positions.count;
  const used = new Set();
  for (let i = 0; i < count; i += 3) {
    const [a,b,c] = [0,1,2].map(k => vertex[geometry.index ? geometry.index.getX(i+k) : i+k]);
    if (a === b || b === c || c === a) continue;
    for (const [u,v] of [[a,b],[b,c],[c,a]]) {
      const key = Math.min(u, v) * representatives.length + Math.max(u, v);
      edges.set(key, (edges.get(key) || 0) + 1);
      parents[root(u)] = root(v); used.add(u);
    }
  }
  const components = new Set([...used].map(root));
  const result = { closed: edges.size > 0 && [...edges.values()].every(n => n === 2),
    seeds: [...components].map(i => representatives[i]) };
  topologies.set(geometry, result);
  return result;
}

function containsComponent(container, parts, transform) {
  const solid = topology(container);
  if (!solid.closed) return null;
  const partTopology = topology(parts);
  if (!partTopology.seeds.length) return null;
  let ambiguous = false;
  for (const seed of partTopology.seeds) {
    const point = seed.clone().applyMatrix4(transform);
    const counts = directions.map(direction => {
      const hits = container.boundsTree.raycast(new Ray(point, direction), DoubleSide).sort((a,b) => a.distance-b.distance);
      let count = 0, last = -Infinity;
      for (const hit of hits) {
        if (hit.distance - last <= 1e-8 * Math.max(1, hit.distance)) continue;
        last = hit.distance; count++;
      }
      return count % 2;
    });
    if (counts.every(value => value === 1)) return true;
    if (counts.some(Boolean)) ambiguous = true;
  }
  return ambiguous ? null : false;
}

export function inspectCadPairs(leftMeshes, rightMeshes) {
  if (!leftMeshes.length || !rightMeshes.length) throw new Error('缺少本次检查覆盖的 CAD 部件');
  const bounds = new Map();
  for (const mesh of [...leftMeshes, ...rightMeshes]) {
    mesh.updateWorldMatrix(true, false);
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    bounds.set(mesh, mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
  }
  let candidates = 0, builtTrees = 0;
  const contacts = [], uncertain = [];
  for (const left of leftMeshes) for (const right of rightMeshes) {
    if (!bounds.get(left).intersectsBox(bounds.get(right))) continue;
    candidates++;
    const a = left.geometry, b = right.geometry;
    for (const geometry of [a,b]) {
      if (!geometry.boundsTree) { geometry.boundsTree = new MeshBVH(geometry, { indirect: true }); builtTrees++; }
    }
    const relative = new Matrix4().copy(left.matrixWorld).invert().multiply(right.matrixWorld);
    const pair = { first: left.name, second: right.name };
    if (a.boundsTree.intersectsGeometry(b, relative)) { contacts.push({ ...pair, kind: 'surface' }); continue; }
    const bInsideA = containsComponent(a, b, relative);
    const aInsideB = bInsideA ? false : containsComponent(b, a, relative.clone().invert());
    if (bInsideA || aInsideB) contacts.push({ ...pair, kind: 'contained' });
    else if (aInsideB === null || bInsideA === null) uncertain.push(pair);
  }
  return { status: contacts.length ? 'contact' : uncertain.length ? 'uncertain' : 'clear', contacts, uncertain,
    pairs: leftMeshes.length * rightMeshes.length, candidates, builtTrees };
}
