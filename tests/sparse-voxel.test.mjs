import test from 'node:test';
import assert from 'node:assert/strict';
import { SparseVoxelStock } from '../sparse-voxel.js';
import { millCutterContour, millCutterRadiusAt, resolveMillCutter } from '../mill-cutter.js';
import { MachineScene } from '../scene.js';
import { Group, MeshStandardMaterial, Scene, Box3 } from 'three';

const stock = options => new SparseVoxelStock({ width: 24, length: 24, depth: 24, resolution: 1, chunkSize: 8, ...options });
const vertical = (s, geometry, start = [0, 0, -6], end = [0, 0, -18]) => s.cutSegment(
  { p: start, axis: [0, 0, 1] }, { p: end, axis: [0, 0, 1] }, geometry,
);

test('两条长直槽沿全长去料，中间薄壁及槽底以下材料完整保留', () => {
  for (const resolution of [1, .5]) {
    const s = stock({ width: 96, length: 6, depth: 4, resolution });
    const tool = { shape: 'flat', radius: .68, cuttingLength: 3 };
    for (const y of [-1, 1]) vertical(s, tool, [-300, y, -2], [300, y, -2]);
    let interior = 0, wall = 0;
    for (let iz = 0; iz < s.nz; iz++) for (let iy = 0; iy < s.ny; iy++) {
      const [, y, z] = s.coordinate(0, iy, iz);
      const distance = Math.min(Math.abs(y + 1), Math.abs(y - 1));
      const cuttingHeight = z >= -2 && z <= 0;
      const mustCut = cuttingHeight && distance < tool.radius - .1;
        const mustRemain = !cuttingHeight || distance > tool.radius + .02;
      if (!mustCut && !mustRemain) continue;
      for (let ix = 0; ix < s.nx; ix++) {
        assert.equal(s.isSolidIndex(ix, iy, iz), mustRemain, `步距 ${resolution}，体素 ${[ix, iy, iz]}`);
        if (mustCut) interior++;
        if (mustRemain && z >= -2 && Math.abs(y) <= .3) wall++;
      }
    }
    assert.ok(interior > 0);
    if (resolution <= .5) assert.ok(wall > 0);
  }
});

test('长切削刃绕固定刀尖转动时覆盖中间姿态并保留圆弧外材料', () => {
  const s = stock({ width: 48, length: 6, depth: 48, resolution: .5 });
  const p = [-20, 0, -44];
  s.cutSegment({ p, axis: [0, 0, 1] }, { p, axis: [1, 0, 0] },
    { shape: 'flat', radius: .8, cuttingLength: 40 });
  for (let degrees = 1; degrees < 90; degrees++) {
    const angle = degrees * Math.PI / 180;
    const point = r => [p[0] + r * Math.sin(angle), 0, p[2] + r * Math.cos(angle)];
    assert.equal(s.isSolidAt(point(36)), false, `距刀尖 36 mm，角度 ${degrees}°`);
    assert.equal(s.isSolidAt(point(42)), true, `距刀尖 42 mm，角度 ${degrees}°`);
  }
});

test('稀疏 box 毛坯按平底刀扫掠去料并统计体积', () => {
  const s = stock();
  assert.equal(s.stats().removedVoxels, 0);
  assert.equal(vertical(s, { shape: 'flat', radius: 2, cuttingLength: 24 }), true);
  const result = s.stats();
  assert.ok(result.removedVoxels > 0);
  assert.equal(result.removedVolumeMm3, result.removedVoxels);
  assert.equal(result.materialVoxels, s.nx * s.ny * s.nz - result.removedVoxels);
  assert.equal(s.isSolidAt([0, 0, -12]), false);
  assert.equal(s.isSolidAt([6, 0, -12]), true);
});

test('cylinder 毛坯保留圆周外材料为空', () => {
  const s = stock({ width: 24, length: 24, shape: 'cylinder' });
  assert.equal(s.isSolidAt([11, 0, -12]), true);
  assert.equal(s.isSolidAt([12, 0, -12]), false);
  vertical(s, { shape: 'flat', radius: 2, cuttingLength: 24 });
  assert.equal(s.isSolidAt([0, 0, -12]), false);
});

test('分块初始化在非整数分辨率下与逐格毛坯定义一致', () => {
  const s = stock({ width: 13.4, length: 10.3, depth: 7.5, resolution: 1.25, chunkSize: 8, shape: 'cylinder' });
  let expected = 0;
  for (let z = 0; z < s.nz; z++) for (let y = 0; y < s.ny; y++) for (let x = 0; x < s.nx; x++) {
    const inside = s.insideStock(x, y, z);
    assert.equal(s.isSolidIndex(x, y, z), inside);
    if (inside) expected++;
  }
  assert.equal(s.stats().materialVoxels, expected);
});

test('球刀、圆角刀和锥球刀均使用真实刀具截面', () => {
  const ball = stock();
  vertical(ball, { shape: 'ball', radius: 3, ballRadius: 3, cuttingLength: 24 }, [0, 0, -10], [0, 0, -10]);
  assert.equal(ball.isSolidAt([0, 0, -10]), false);
  assert.equal(ball.isSolidAt([0, 0, -14]), true);

  const bull = stock();
  vertical(bull, { shape: 'bull', radius: 3, cornerRadius: 1, cuttingLength: 24 });
  assert.equal(bull.isSolidAt([2, 0, -12]), false);
  assert.equal(bull.isSolidAt([4, 0, -12]), true);

  const taper = stock();
  vertical(taper, { shape: 'taper-ball', radius: 3, ballRadius: 2, taperAngle: 8, cuttingLength: 24 });
  assert.equal(taper.isSolidAt([0, 0, -8]), false);
  assert.ok(taper.stats().removedVoxels > 0);

  const wideTaper = stock();
  vertical(wideTaper, { shape: 'taper-ball', radius: 3, ballRadius: 2, taperAngle: 45, cuttingLength: 10 }, [0, 0, -10], [0, 0, -10]);
  assert.equal(wideTaper.isSolidAt([4.5, 0, -2]), false, '锥球刀末端半径应纳入扫掠包围盒');
});

test('球头刀只在刃长内切侧壁，显示刀杆不扩大去料体积', () => {
  const s = stock({ width: 12, length: 12, depth: 12, resolution: .25 });
  const tip = [0, 0, -10], axis = [0, 0, 1];
  assert.equal(s.removeToolAt(tip, axis, { shape: 'ball', radius: 2, cuttingLength: 6 }), true);
  assert.equal(s.isSolidAt([1.75, 0, -5.5]), false, '球冠上方的圆柱形切削刃应去料');
  assert.equal(s.isSolidAt([0, 0, -3.75]), true, '越过有效刃长是刀杆，即使穿入毛坯也不能去料');
  assert.equal(s.isSolidAt([2.25, 0, -5.5]), true, '没有碰到刃线的侧壁应保留');
});

test('锥球刀以相切球冠和锥面共用一个毫米轮廓，保留零锥度', () => {
  const p = resolveMillCutter({ shape: 'taper-ball', ballRadius: 2, taperAngle: 45, cuttingLength: 5 });
  const h = 2 - Math.SQRT2;
  assert.ok(Math.abs(p.tangentHeight - h) < 1e-14);
  assert.ok(Math.abs(millCutterRadiusAt(p, h) - Math.SQRT2) < 1e-14);
  assert.ok(Math.abs(millCutterRadiusAt(p, 3) - (1 + 2 * Math.SQRT2)) < 1e-14);
  const samples = millCutterContour(p);
  const join = samples.find(([r, y]) => Math.abs(y - h) < 1e-14 && Math.abs(r - Math.SQRT2) < 1e-14);
  assert.ok(join, '显示网格必须包含真实切点');
  const s = stock({ resolution: .01, width: .01, length: .01, depth: .01 });
  const tip = [0, 0, 0];
  assert.equal(s.toolProfile([3.7, 0, 3], [0, 0, 2], { ...p, tip }), true, '锥体内点不会被旧的球赤道分界遗漏');
  assert.equal(s.toolProfile([3.9, 0, 3], [0, 0, 1], { ...p, tip }), false);

  const zero = resolveMillCutter({ shape: 'taper-ball', ballRadius: 2, taperAngle: 0, cuttingLength: 12 });
  assert.equal(millCutterRadiusAt(zero, 12), 2);
  assert.equal(s.toolProfile([2.2, 0, 10], [0, 0, 1], { ...zero, tip }), false);
});

test('五轴显示按有效刃长绘制刀刃，长度补偿只移动刀柄挂点', () => {
  const material = new MeshStandardMaterial();
  const target = Object.assign(Object.create(MachineScene.prototype), {
    tool: new Group(), scene: new Scene(), system: 'five-axis', toolChange: {},
    materials: { cutter: material, steel: material, accent: material, dark: material },
    invalidate() {},
  });
  const input = { shape: 'taper-ball', radius: 2.85, ballRadius: 3, taperAngle: 0, cuttingLength: 17 };
  for (const physicalLength of [-10, 0, 15]) {
    target.makeTool(10, { ...input, physicalLength });
    target.tool.updateMatrixWorld(true);
    const cutter = target.tool.getObjectByName('mill-cutting-body');
    const shank = target.tool.getObjectByName('mill-tool-shank');
    const holder = target.tool.getObjectByName('holder-phase-mark');
    const box = new Box3().setFromObject(cutter);
    const shankBox = new Box3().setFromObject(shank);
    const holderBox = new Box3().setFromObject(holder);
    assert.equal(box.min.y, 0);
    assert.ok(Math.abs(box.max.y - 17 * 2.1) < 1e-5);
    assert.ok(Math.abs(box.max.x - 3 * 2.1) < 1e-5);
    assert.ok(Math.abs(shankBox.min.y - box.max.y) < 1e-5);
    assert.ok(Math.abs(holderBox.max.y - holderBox.min.y - 48) < 1e-5, '主轴夹头的轴向尺寸不可随刀长差缩放');
    assert.ok(Math.abs(holderBox.min.y - (247 - 24 + physicalLength * 2.1)) < 1e-5,
      '夹头从刀尖开始的位置应随实际刀长差移动，保持自身比例');
    assert.equal(target.tool.userData.profile.taperAngle, 0);
    assert.equal(target.tool.userData.mountOffsetY, 334 + physicalLength * 2.1);
  }
});

test('A/C 姿态插值能扫掠，局部更新只触及邻近块', () => {
  const s = stock({ width: 64, length: 64, depth: 64 });
  s.consumeDirtyChunks();
  const before = [...s.chunks.keys()];
  s.cutSegment({ p: [-6, 0, -10], axis: [0, 1, 0] }, { p: [6, 0, -10], axis: [1, 0, 0] },
    { shape: 'bull', radius: 2, cornerRadius: .5, cuttingLength: 4 });
  const dirty = s.consumeDirtyChunks().map(item => item.key);
  assert.ok(!dirty.includes('7,7,7'));
  assert.ok(s.stats().removedVoxels > 0);
  assert.equal(s.isSolidAt([0, 0, -10]), false);
  assert.equal(s.isSolidAt([9, 9, -10]), true);
});

test('同一段重放结果一致，reset 可恢复', () => {
  const geometry = { shape: 'taper-ball', radius: 2.5, ballRadius: 2, taperAngle: 5, cuttingLength: 24 };
  const start = { p: [-5, -3, -10], axis: [0, 0, 1] };
  const end = { p: [5, 3, -10], axis: [0.25, .95, .15] };
  const one = stock();
  one.cutSegment(start, end, geometry);
  const replay = stock();
  replay.cutSegment(start, end, geometry);
  assert.equal(replay.stats().removedVoxels, one.stats().removedVoxels);
  assert.equal(replay.isSolidAt([0, 0, -10]), one.isSolidAt([0, 0, -10]));
  replay.reset();
  assert.equal(replay.stats().removedVoxels, 0);
  assert.equal(replay.stats().materialVoxels, replay.nx * replay.ny * replay.nz);
  assert.equal(replay.isSolidAt([0, 0, -10]), true);
});

test('逐块取出脏网格不复制整个待处理集合，空块仍可提交删除', () => {
  const s = stock({ width: 16, length: 16, depth: 16, chunkSize: 8 });
  const expected = s.dirtyChunks.size;
  let consumed = 0;
  while (s.consumeNextDirtyChunk()) consumed++;
  assert.equal(consumed, expected);
  assert.equal(s.stats().dirtyChunks, 0);
});

test('单体素删除与模板复位保持材料计数一致', () => {
  const s = stock({ width: 16, length: 16, depth: 16, chunkSize: 8 });
  const initial = s.stats().materialVoxels;
  const baseData = s.baseChunks.get('1,1,1').data;
  assert.equal(s.removeIndex(8, 8, 8), true);
  assert.equal(s.removeIndex(8, 8, 8), false);
  assert.equal(s.stats().materialVoxels, initial - 1);
  assert.equal(baseData[s.localIndex(8, 8, 8)], 1, '切削不能修改复位用的基线块');
  s.reset();
  assert.equal(s.stats().materialVoxels, initial);
});

test('完整实心块共享占用，CPU 和 CUDA 掩码首次切入只复制命中块，可重复恢复同一断点', () => {
  const s = stock({ width: 4, length: 4, depth: 4, resolution: .25, chunkSize: 8 });
  const buffers = () => new Set([...s.chunks.values(), ...s.baseChunks.values()].map(chunk => chunk.data)).size;
  assert.equal(s.chunks.size, 8);
  assert.equal(buffers(), 1);
  assert.ok(s.removeIndex(1, 1, 1));
  assert.equal(buffers(), 2);
  const snapshot = s.exportState(), prepared = s.validateState(snapshot);
  s.importState(prepared);
  const masks = new Uint32Array(3 + 8 ** 3 / 32);
  masks[0] = 1;
  masks[3] = 1;
  s.applyRemovalMasks(masks, { cutSegments: 1, cutSamples: 1 });
  assert.equal(s.isSolidIndex(8, 0, 0), false);
  assert.equal(s.isBaseSolidIndex(8, 0, 0), true);
  s.importState(prepared);
  assert.equal(s.isSolidIndex(8, 0, 0), true);
  s.removeToolAt([-.8, -.8, -3.5], [0, 0, 1], { radius: .7, cuttingLength: 1 });
  s.importState(prepared);
  assert.deepEqual(s.exportState(), snapshot);
  s.reset();
  assert.equal(buffers(), 1);
  assert.equal(s.stats().removedVoxels, 0);
});

test('旧工作区逐字节计算的毛坯签名仍可校验与恢复', () => {
  const s = stock({ width: 4, length: 4, depth: 4, chunkSize: 4 });
  s.removeIndex(1, 2, 0);
  const snapshot = { ...s.exportState(), baseSignature: '1-a34a3f5-c828fc85' };
  s.reset();
  s.importState(snapshot);
  assert.equal(s.isSolidIndex(1, 2, 0), false);
  assert.equal(s.stats().removedVoxels, 1);
});

test('边界切削按体素中心去料，刀刃与毛坯外表面相切时不扩大刀径', () => {
  const outside = stock({ width: 8, length: 8, depth: 8, chunkSize: 4 });
  outside.consumeDirtyChunks();
  const before = outside.stats();
  assert.equal(outside.removeToolAt([6, 0, -4], [0, 0, 1], { shape: 'flat', radius: 1, cuttingLength: 4 }), false);
  assert.deepEqual(outside.stats(), { ...before, dirtyChunks: 0 });

  const boundary = stock({ width: 8, length: 8, depth: 8, chunkSize: 4 });
  boundary.consumeDirtyChunks();
  const cutter = { shape: 'flat', radius: 2.5, cuttingLength: 4 };
  assert.equal(boundary.removeToolAt([6.5, 0, -4], [0, 0, 1], cutter), false);
  assert.equal(boundary.removeToolAt([5.9, .5, -4], [0, 0, 1], cutter), true);
  assert.equal(boundary.isSolidAt([3.5, .5, -3.5]), false);
  assert.equal(boundary.isSolidAt([2.5, .5, -3.5]), true);
});

test('体素表面网格合并平面、保留外法线并跳过被实心包围的完整块', () => {
  const full = stock({ width: 24, length: 24, depth: 24, chunkSize: 8, smoothNormals: false });
  assert.equal(full.chunkGeometry('1,1,1'), null, '六个邻块完整时内部块没有外表面');

  const rawStock = stock({ width: 8, length: 8, depth: 8, chunkSize: 8, smoothNormals: false });
  const rawSurface = rawStock.chunkGeometry('0,0,0');
  assert.ok(rawSurface.cutFaces.every(value => value === 0), '原始毛坯外表面应标为未切削');

  const surface = stock({ width: 8, length: 8, depth: 8, chunkSize: 8, smoothNormals: false });
  for (let z = 0; z < 8; z++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    if (x !== 4 || y !== 4 || z !== 4) surface.removeIndex(x, y, z);
  }
  const isolated = surface.chunkGeometry('0,0,0');
  assert.equal(isolated.indices.length / 6, 6, '孤立体素应恰有六个边界四边形');
  assert.equal(isolated.positions.length / 3, 24);
  assert.equal(isolated.cutFaces.length, isolated.positions.length / 3, '每个顶点都应有切削面标志');
  assert.ok(isolated.cutFaces.every(value => value === 1), '切削形成的内壁应标为已切削');
  for (let offset = 0; offset < isolated.indices.length; offset += 3) {
    const [ia, ib, ic] = isolated.indices.slice(offset, offset + 3).map(index => index * 3);
    const a = isolated.positions.slice(ia, ia + 3), b = isolated.positions.slice(ib, ib + 3), c = isolated.positions.slice(ic, ic + 3);
    const ab = b.map((value, axis) => value - a[axis]);
    const ac = c.map((value, axis) => value - a[axis]);
    const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const normal = isolated.normals.slice(ia, ia + 3);
    assert.ok(cross.reduce((sum, value, axis) => sum + value * normal[axis], 0) > 0, '三角形绕序应朝向外法线');
  }

});

test('非整块 box 的分块网格只显示外边界，不重复内部块面', () => {
  const s = stock({ width: 10, length: 9, depth: 11, chunkSize: 8, smoothNormals: false });
  let exposedArea = 0;
  for (const key of s.chunks.keys()) {
    const geometry = s.chunkGeometry(key);
    if (!geometry) continue;
    for (let offset = 0; offset < geometry.positions.length; offset += 12) {
      const a = geometry.positions.slice(offset, offset + 3);
      const b = geometry.positions.slice(offset + 3, offset + 6);
      const d = geometry.positions.slice(offset + 9, offset + 12);
      const ab = b.map((value, axis) => value - a[axis]);
      const ad = d.map((value, axis) => value - a[axis]);
      exposedArea += Math.hypot(ab[1] * ad[2] - ab[2] * ad[1], ab[2] * ad[0] - ab[0] * ad[2], ab[0] * ad[1] - ab[1] * ad[0]);
    }
  }
  assert.equal(exposedArea, 2 * (10 * 9 + 10 * 11 + 9 * 11));
});

test('平滑法线在分块边界连续且保持单位长度', () => {
  const s = stock({ width: 16, length: 8, depth: 8, chunkSize: 8 });
  const left = s.chunkGeometry('0,0,0');
  const right = s.chunkGeometry('1,0,0');
  const vertices = geometry => new Map(Array.from({ length: geometry.positions.length / 3 }, (_, index) => {
    const offset = index * 3;
    const key = geometry.positions.slice(offset, offset + 3).map(value => value.toFixed(6)).join(',');
    return [key, geometry.normals.slice(offset, offset + 3)];
  }));
  const leftVertices = vertices(left), rightVertices = vertices(right);
  let shared = 0;
  for (const [key, normal] of leftVertices) {
    const neighbor = rightVertices.get(key);
    if (!neighbor) continue;
    shared++;
    assert.deepEqual(neighbor, normal, `分块接缝顶点 ${key} 的显示法线应一致`);
  }
  assert.ok(shared > 0, '相邻分块应共享至少一个边界顶点');
  for (const geometry of [left, right]) for (let index = 0; index < geometry.normals.length; index += 3) {
    const length = Math.hypot(...geometry.normals.slice(index, index + 3));
    assert.ok(Math.abs(length - 1) < 1e-12, '平滑法线应为归一化向量');
  }
});

function weldedSurface(geometries) {
  const faces = new Set(), edges = new Map();
  let volume = 0, cutFaces = 0;
  for (const mesh of geometries.filter(Boolean)) {
    const point = index => mesh.positions.slice(index * 3, index * 3 + 3);
    const coordinates = Array.from({ length: mesh.positions.length / 3 }, (_, index) =>
      point(index).map(value => Math.round(value * 1e9)).join(','));
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const ids = mesh.indices.slice(i, i + 3);
      const [a, b, c] = ids.map(point);
      const ab = b.map((value, axis) => value - a[axis]), ac = c.map((value, axis) => value - a[axis]);
      const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
      assert.ok(Math.hypot(...cross) > 1e-10, '曲面三角形必须有面积');
      for (const id of ids) {
        const normal = mesh.normals.slice(id * 3, id * 3 + 3);
        assert.ok(normal.reduce((sum, value, axis) => sum + value * cross[axis], 0) > 0, '显示法线应朝向面外侧');
        assert.equal(mesh.cutFaces[id], mesh.cutFaces[ids[0]], '同一三角形应用一致的切削色');
      }
      volume += a.reduce((sum, value, axis) => sum + value * cross[axis] / 6, 0);
      const corners = ids.map(id => coordinates[id]);
      const key = corners.toSorted().join('|');
      assert.ok(!faces.has(`${mesh.cutFaces[ids[0]]}:${key}`), '两个分块不能重复发出同一三角形');
      faces.add(`${mesh.cutFaces[ids[0]]}:${key}`);
      cutFaces += mesh.cutFaces[ids[0]];
      for (let j = 0; j < 3; j++) {
        const edge = [corners[j], corners[(j + 1) % 3]].sort().join('|');
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
    }
  }
  for (const count of edges.values()) assert.equal(count, 2, '展示曲面应闭合，且每条边只连接两面');
  return { faces, volume, cutFaces };
}

test('曲面平滑细化轮廓，分块提取与全局一致且保留切削颜色', () => {
  const options = { width: 9, length: 9, depth: 6, resolution: .5, shape: 'cylinder' };
  const tiled = stock({ ...options, chunkSize: 4 });
  const single = stock({ ...options, chunkSize: 32 });
  const raw = stock({ ...options, chunkSize: 4, smoothNormals: false });
  for (const target of [tiled, single, raw]) {
    // 保留薄隔壁，内槽横跨多个分块，另加两个对角接触的孔。
    for (let z = 3; z <= 8; z++) for (let y = 6; y <= 11; y++) for (const x of [7, 9]) target.removeIndex(x, y, z);
    target.removeIndex(4, 4, 4);
    target.removeIndex(5, 5, 4);
  }
  const before = raw.exportState(), stats = raw.stats();
  const geometry = [...tiled.chunks.keys()].map(key => tiled.chunkGeometry(key));
  assert.ok(geometry.filter(Boolean).some(chunk => chunk.positions.some(coordinate => Math.abs(coordinate * 2 - Math.round(coordinate * 2)) > 1e-9)),
    '平滑曲面的顶点应能位于原体素边界网格之间');
  const split = weldedSurface(geometry), joined = weldedSurface([single.chunkGeometry('0,0,0')]);
  assert.deepEqual(split.faces, joined.faces, '跨块边缘和角点须与全局曲面逐面相同');
  assert.ok(split.cutFaces > 0 && split.cutFaces < split.faces.size);
  const materialVolume = tiled.materialVoxels * tiled.resolution ** 3;
  assert.ok(Math.abs(split.volume - materialVolume) / materialVolume < .05, '此曲面样本的显示体积误差应低于 5%');
  assert.deepEqual(tiled.exportState(), before);
  assert.deepEqual(tiled.stats(), stats);
});

test('CPU、CUDA 掩码、单体素删除与快照均仅刷新所需角邻块', () => {
  const options = { width: 12, length: 12, depth: 12, chunkSize: 4 };
  const target = stock(options);
  target.removeIndex(4, 4, 4);
  const snapshot = target.exportState();
  const affected = new Set(['0,0,0', '1,0,0', '0,1,0', '1,1,0', '0,0,1', '1,0,1', '0,1,1', '1,1,1']);
  const cuts = [
    s => s.removeIndex(4, 4, 4),
    s => s.removeToolAt([-1.5, -1.5, -7.6], [0, 0, 1], { shape: 'flat', radius: .1, cuttingLength: .2 }),
    s => s.applyRemovalMasks(Uint32Array.of(1, 1, 1, 1, 0), { cutSegments: 0, cutSamples: 0 }),
    s => s.importState(snapshot),
  ];
  for (const cut of cuts) {
    const s = stock(options);
    s.consumeDirtyChunks();
    cut(s);
    assert.deepEqual(s.dirtyChunks, affected);
    assert.deepEqual(s.exportState(), snapshot);
  }
  const interior = stock(options);
  interior.consumeDirtyChunks();
  interior.removeIndex(5, 5, 5);
  assert.deepEqual([...interior.dirtyChunks], ['1,1,1']);
});

test('侧向扫掠后，仅更新脏块的网格仍包围正确的剩余材料体积', () => {
  const s = stock({ width: 20, length: 20, depth: 15, resolution: 1.25, chunkSize: 4, shape: 'cylinder', smoothNormals: false });
  const visible = new Map();
  const submitDirty = () => {
    for (const { key, geometry } of s.consumeDirtyChunks()) {
      if (geometry) visible.set(key, geometry);
      else visible.delete(key);
    }
  };
  const meshVolume = () => {
    // 三角形和原点组成有向四面体；求和应扣除切口体积，并抵消各块之间的内部贡献。
    let sixVolume = 0;
    for (const { positions, indices } of visible.values()) {
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
        const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
        const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
        const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
        sixVolume += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      }
    }
    return sixVolume / 6;
  };
  submitDirty();
  const initialVolume = meshVolume();
  assert.ok(Math.abs(initialVolume - s.stats().materialVoxels * s.resolution ** 3) < 1e-8);
  assert.equal(s.cutSegment({ p: [-11, -2.5, -7.5], axis: [1, 0, 0] }, { p: [1.25, -2.5, -7.5], axis: [1, 0, 0] },
    { shape: 'flat', radius: 2.5, cuttingLength: 5 }), true);
  submitDirty();
  const remainingVolume = meshVolume();
  assert.ok(Math.abs(remainingVolume - s.stats().materialVoxels * s.resolution ** 3) < 1e-8);
  assert.ok(Math.abs(initialVolume - remainingVolume - s.stats().removedVolumeMm3) < 1e-8);
});

test('稀疏体素材料断点可往返恢复，且只标脏变化分块及邻块', () => {
  const source = stock({ width: 24, length: 24, depth: 24, chunkSize: 8, shape: 'cylinder' });
  source.consumeDirtyChunks();
  for (let z = 0; z < 8; z++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) source.removeIndex(x, y, z);
  source.removeIndex(8, 8, 8);
  const snapshot = source.exportState();
  assert.equal(snapshot.backend, 'sparse-voxel-v1');
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.geometry.chunkSize, 8);
  assert.equal(snapshot.chunks.length, 2, '只序列化含删除差异的块');
  assert.deepEqual(snapshot.chunks.map(({ cx, cy, cz }) => [cx, cy, cz]), [[0, 0, 0], [1, 1, 1]]);
  assert.equal(Buffer.from(snapshot.chunks[0].removedMask, 'base64').length, 64);

  const restored = stock({ width: 24, length: 24, depth: 24, chunkSize: 8, shape: 'cylinder' });
  restored.consumeDirtyChunks();
  const prepared = restored.validateState(snapshot);
  assert.equal(restored.stats().removedVoxels, 0, '校验阶段不能改变材料');
  restored.importState(prepared);
  assert.deepEqual(restored.exportState(), snapshot);
  assert.equal(restored.stats().removedVoxels, source.stats().removedVoxels);
  assert.equal(restored.stats().materialVoxels, source.stats().materialVoxels);
  assert.equal(restored.chunks.has('0,0,0'), false, '完整去空的块应从稀疏映射移除');
  assert.equal(restored.isSolidIndex(8, 8, 8), false);
  assert.equal(restored.isSolidIndex(9, 8, 8), true);
  assert.ok(restored.dirtyChunks.has('0,0,0'), '空块需要触发旧网格删除');
  assert.ok(restored.dirtyChunks.has('1,0,0'), '分块边界变化需要刷新相邻块');
  assert.ok(restored.dirtyChunks.has('1,1,1'));
  assert.ok(restored.stats().dirtyChunks < restored.baseChunks.size, '导入不能把整个毛坯都重新标脏');
});

test('体素材料断点拒绝错误几何、计数、坐标、位图和非毛坯删除且不部分修改', () => {
  const source = stock({ width: 16, length: 16, depth: 16, chunkSize: 8, shape: 'cylinder' });
  source.removeIndex(7, 7, 7);
  const valid = source.exportState();
  const target = stock({ width: 16, length: 16, depth: 16, chunkSize: 8, shape: 'cylinder' });
  target.removeIndex(8, 8, 8);
  target.consumeDirtyChunks();
  const beforeState = target.exportState();
  const beforeStats = target.stats();
  const beforeDirty = [...target.dirtyChunks];

  const outsideBase = structuredClone(valid);
  const outsideMask = Uint8Array.from(Buffer.from(outsideBase.chunks[0].removedMask, 'base64'));
  const baseChunk = target.baseChunks.get(`${outsideBase.chunks[0].cx},${outsideBase.chunks[0].cy},${outsideBase.chunks[0].cz}`);
  const absentIndex = baseChunk.data.findIndex(value => value === 0);
  assert.ok(absentIndex >= 0, '圆柱分块应含毛坯外空体素');
  outsideMask[absentIndex >> 3] |= 1 << (absentIndex & 7);
  const encodeMask = bytes => btoa(String.fromCharCode(...bytes));
  outsideBase.chunks[0].removedMask = encodeMask(outsideMask);

  const cases = [
    ['版本', { ...structuredClone(valid), version: 2 }],
    ['基准毛坯签名', { ...structuredClone(valid), baseSignature: 'changed-stock' }],
    ['几何', { ...structuredClone(valid), geometry: { ...valid.geometry, resolution: 2 } }],
    ['计数', { ...structuredClone(valid), materialVoxels: valid.materialVoxels + 1 }],
    ['越界坐标', { ...structuredClone(valid), chunks: [{ ...valid.chunks[0], cx: 99 }] }],
    ['位图长度', { ...structuredClone(valid), chunks: [{ ...valid.chunks[0], removedMask: 'AA==' }] }],
    ['毛坯外体素', outsideBase],
    ['重复分块', { ...structuredClone(valid), chunks: [...structuredClone(valid).chunks, structuredClone(valid).chunks[0]] }],
  ];
  for (const [label, invalid] of cases) {
    assert.throws(() => target.validateState(invalid), undefined, `${label}必须在校验阶段拒绝`);
    assert.throws(() => target.importState(invalid), undefined, `${label}必须在导入阶段拒绝`);
    assert.deepEqual(target.exportState(), beforeState, `${label}失败不能修改材料`);
    assert.deepEqual(target.stats(), beforeStats, `${label}失败不能修改统计`);
    assert.deepEqual([...target.dirtyChunks], beforeDirty, `${label}失败不能修改待渲染块`);
  }
});

test('体素材料断点的预校验结果不可被原载荷后续改写，且不可跨毛坯实例应用', () => {
  const source = stock({ width: 16, length: 16, depth: 16, chunkSize: 8 });
  source.removeIndex(7, 7, 7);
  const snapshot = source.exportState();
  const target = stock({ width: 16, length: 16, depth: 16, chunkSize: 8 });
  const prepared = target.validateState(snapshot);
  snapshot.chunks[0].removedMask = 'bad';
  target.importState(prepared);
  assert.equal(target.isSolidIndex(7, 7, 7), false);

  const other = stock({ width: 16, length: 16, depth: 16, chunkSize: 8 });
  assert.throws(() => other.importState(prepared), /另一份毛坯/);
  assert.equal(other.stats().removedVoxels, 0);
});
