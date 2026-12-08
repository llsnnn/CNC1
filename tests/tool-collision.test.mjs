// 日期：2026-11-23；执行者：Codex。验证非切削刀具部件与体素剩余材料的接触。
import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Matrix4, Vector3 } from 'three';
import { interpolateDmg75Pose } from '../dmg75-kinematics.js';
import { MachineScene } from '../scene.js';
import { SparseVoxelStock } from '../sparse-voxel.js';
import { inspectHeightFieldToolStock, inspectToolStockContacts } from '../tool-collision.js';

const component = { role: 'holder', lower: 5, upper: 13, radius: 1 };

test('三轴非切削刀段按实际三角片插值检查斜坡、小刀位于顶点之间和已铣穿区域', () => {
  const surface = { nx: 1, ny: 1, startX: 20, startY: -10, cellX: 2, cellY: 2,
    depth: 6, values: new Float32Array([-4,0,-4,0]) };
  const parts = [{ role: 'shank', lower: 1, upper: 3, radius: .05 }];
  const check = (x, z) => inspectHeightFieldToolStock(surface, [x,-9,z], parts);
  assert.equal(check(21.5,-2.2).status, 'collision');
  assert.equal(check(20.5,-2.2).status, 'clear');
  assert.equal(check(21.5,.5).status, 'clear');
  assert.equal(check(19,-3).status, 'clear');
  const tangent = inspectHeightFieldToolStock(surface, [22.5,-9,-2], [{ ...parts[0], radius: .5 }]);
  assert.equal(tangent.status, 'clear');
  surface.values.fill(-6);
  assert.equal(check(21.5,-8).status, 'clear');
  assert.equal(inspectHeightFieldToolStock(surface, [21.5,-2,-2], [{ role: 'shank', lower: 2, upper: 1, radius: 1 }]).status,
    'unavailable');
});

function inspect(stock, toolY) {
  return inspectToolStockContacts({
    voxelStock: stock,
    stockMatrixWorld: new Matrix4(),
    toolMatrixWorld: new Matrix4().makeTranslation(0, toolY * 2.1, 0),
    workOriginSceneY: 0,
    components: [component],
  });
}

test('非切削刀柄侵入剩余毛坯时返回碰撞部件和体素位置', () => {
  const stock = new SparseVoxelStock({ width: 20, length: 20, depth: 20, resolution: 1 });
  const result = inspect(stock, -10);
  assert.equal(result.status, 'collision');
  assert.equal(result.method, 'sparse-voxel-center-sampling');
  assert.equal(result.contacts[0].component, 'holder');
  assert.equal(result.contacts[0].voxel.length, 3);
  assert.ok(result.contacts[0].positionMm.every(Number.isFinite));
  assert.equal(result.voxelResolutionMm, 1);
  assert.ok(result.conservativeToleranceMm > 0);
});

test('已被刀刃去除的体素不再造成刀柄碰撞', () => {
  const stock = new SparseVoxelStock({ width: 20, length: 20, depth: 20, resolution: 1 });
  stock.removeToolAt([0, 0, -10], [0, 0, 1], { shape: 'flat', radius: 3, cuttingLength: 10 });
  const result = inspectToolStockContacts({
    voxelStock: stock, stockMatrixWorld: new Matrix4(),
    toolMatrixWorld: new Matrix4().makeTranslation(0, -10 * 2.1, 0), workOriginSceneY: 0,
    components: [{ role: 'holder', lower: 10, upper: 13, radius: 1 }],
  });
  assert.equal(result.status, 'clear');
  assert.deepEqual(result.contacts, []);
});

test('远离毛坯的刀柄返回无接触结果', () => {
  const stock = new SparseVoxelStock({ width: 20, length: 20, depth: 20, resolution: 1 });
  const tool = new Matrix4().makeTranslation(30 * 2.1, 0, 0);
  const result = inspectToolStockContacts({ voxelStock: stock, stockMatrixWorld: new Matrix4(),
    toolMatrixWorld: tool, workOriginSceneY: 0, components: [component] });
  assert.equal(result.status, 'clear');
  assert.deepEqual(result.contacts, []);
});

test('体素对角余量超过半对角线时不把边角邻近误报为接触', () => {
  const voxelStock = {
    width: 1, length: 1, depth: 1, resolution: 1,
    nx: 1, ny: 1, nz: 1,
    coordinate: () => [0, 0, 0],
    isSolidIndex: () => true,
  };
  const toolMatrixWorld = new Matrix4().makeTranslation(-1.75 * 2.1, -4.5 * 2.1, 0);
  const result = inspectToolStockContacts({
    voxelStock, stockMatrixWorld: new Matrix4(), toolMatrixWorld, workOriginSceneY: 0,
    components: [{ role: 'shank', lower: 5, upper: 13, radius: 1 }],
  });
  assert.equal(result.status, 'clear');
});

test('非法非切削碰撞体被明确拒绝', () => {
  const stock = new SparseVoxelStock({ width: 10, length: 10, depth: 10, resolution: 1 });
  assert.throws(() => inspectToolStockContacts({ voxelStock: stock, stockMatrixWorld: new Matrix4(),
    toolMatrixWorld: new Matrix4(), workOriginSceneY: 0, components: [{ role: 'holder', lower: 4, upper: 3, radius: 1 }] }), /碰撞部件定义无效/);
});

test('五轴固定姿态短线段检出体素角部的段内擦碰，外移后净空', () => {
  const voxelStock = new SparseVoxelStock({ width: 1, length: 1, depth: 1, resolution: 1 });
  const rotary = { A: 0, B: 0, C: 0 };
  const scene = Object.assign(Object.create(MachineScene.prototype), {
    system: 'five-axis', voxelMode: true, voxelStock, voxelBaselineReady: true,
    stock: new Group(), tool: new Group(), workOrigin: new Vector3(), stockDimensions: [1, 1, 1],
    currentRotary: { ...rotary }, previousRotary: { ...rotary }, fixtureBoxes: [],
    setPosition(point, axes) {
      this.currentPoint = [...point];
      this.currentRotary = { ...axes };
      this.tool.position.set(point[0], point[2], -point[1]).multiplyScalar(2.1);
    },
  });
  const radius = 1;
  scene.tool.userData.nonCuttingProfile = [{ role: 'shank', lower: .25, upper: 1.25, radius }];
  // 单格的 XY 正角在 (.5,.5)，中点的刀杆圆侧面侵入该角约 .0014 mm。
  const center = .5 + radius * Math.SQRT1_2 - .001;
  const point = (offset, shift = 0) => [center + shift + offset, center + shift - offset, -1.25];
  const start = point(-.14), middle = point(0), end = point(.14);
  const distanceToCorner = ([x, y]) => Math.hypot(x - .5, y - .5);
  assert.ok(distanceToCorner(start) > radius && distanceToCorner(end) > radius && distanceToCorner(middle) < radius);
  const staticCheck = position => {
    scene.setPosition(position, rotary);
    return scene.inspectNonCuttingToolStockCollision().status;
  };
  assert.deepEqual([start, middle, end].map(staticCheck), ['clear', 'collision', 'clear']);
  const sweep = (a, b) => scene.inspectNonCuttingToolSweep({ p: a, rotary }, { p: b, rotary },
    { interpolatePose: interpolateDmg75Pose });
  assert.equal(sweep(point(-.14, .5), point(.14, .5)).status, 'clear');
  const result = sweep(start, end);
  assert.equal(result.status, 'collision');
  assert.equal(result.collision.contacts[0].component, 'shank');
});

test('毛坯体素基准尚未就绪时，扫掠结果不得报告净空', () => {
  const scene = Object.assign(Object.create(MachineScene.prototype), {
    voxelMode: true,
    voxelStock: {},
    voxelBaselineReady: false,
    tool: { userData: { nonCuttingProfile: [component] } },
  });
  const result = scene.inspectNonCuttingToolSweep(
    { p: [0, 0, 0] },
    { p: [0, 0, 1] },
  );
  assert.equal(result.status, 'unavailable');
  assert.match(result.reason, /基准尚未完成/);
});

test('机型缺少夹具回转中心时旋转扫掠返回不可检查', () => {
  const scene = Object.assign(Object.create(MachineScene.prototype), {
    system: 'five-axis', voxelMode: true,
    voxelStock: new SparseVoxelStock({ width: 2, length: 2, depth: 2, resolution: 1 }),
    voxelBaselineReady: true, stockDimensions: [2, 2, 2], fixtureBoxes: [{}],
    modelAdapter: null, currentPoint: [0, 0, 0], currentRotary: { A: 0 }, previousRotary: { A: 0 },
    tool: { userData: {
      fixtureCuttingProfile: [{ role: 'cutter', lower: 0, upper: 1, radius: .5 }],
      nonCuttingProfile: [{ role: 'shank', lower: 1, upper: 2, radius: .5 }],
    } },
  });
  const result = scene.inspectNonCuttingToolSweep(
    { p: [0, 0, 0], rotary: { A: 0 } },
    { p: [0, 0, 0], rotary: { A: 1 } },
    { interpolatePose: (first, last, fraction) => ({
      point: first.p.map((value, axis) => value + (last.p[axis] - value) * fraction),
      rotary: { A: last.rotary.A * fraction },
    }) },
  );
  assert.equal(result.status, 'unavailable');
  assert.match(result.reason, /缺少夹具回转中心数据/);
});

test('三轴连续扫掠检查高度场中途接触，并在开槽预测后恢复原材料', () => {
  const surface = { nx: 1, ny: 1, startX: 20, startY: -2, cellX: 2, cellY: 2,
    width: 2, length: 2, depth: 10, values: new Float32Array(4), revision: 0,
    removedVertices: 0, maxDepthMm: 0 };
  const components = [{ role: 'shank', lower: 1, upper: 3, radius: .5 }];
  const scene = Object.assign(Object.create(MachineScene.prototype), {
    system: 'mill', millSurface: surface, voxelMode: false, voxelStock: null, fixtureBoxes: [],
    stockDimensions: [2, 2, 10], stockSweepOnly: false, mountedTool: 1,
    tool: { userData: { nonCuttingProfile: components, fixtureCuttingProfile: [], shape: 'flat', radius: 1.5,
      profile: { radius: 1.5 } } }, currentPoint: [18, -1, -2], currentRotary: {}, previousRotary: {},
    millGridX: (i, j) => surface.startX + i * surface.cellX,
    markMillDirty: () => {},
  });
  scene.setPosition = point => { scene.currentPoint = [...point]; };
  scene.inspectNonCuttingToolStockCollision = () => inspectHeightFieldToolStock(surface, scene.currentPoint, components);
  const first = { p: [18, -1, -2], rapid: true, spindle: 0, toolShape: 'flat', toolRadius: 1.5 };
  const last = { p: [24, -1, -2], rapid: true, spindle: 0, toolShape: 'flat', toolRadius: 1.5 };
  const clear = scene.inspectNonCuttingToolSweep(first, last, { spatialStepMm: 1 });
  assert.equal(clear.status, 'collision');
  assert.equal(clear.method, 'sampled-heightfield-sweep');
  assert.equal(clear.collision.target, 'mill-stock');
  assert.ok(clear.fraction > 0 && clear.fraction < 1);

  const before = [...surface.values];
  const cuttingLast = { ...last, rapid: false, spindle: 1 };
  const cut = scene.inspectNonCuttingToolSweep(first, cuttingLast, { spatialStepMm: 1, cutting: true });
  assert.equal(cut.status, 'clear');
  assert.deepEqual([...surface.values], before);
  assert.equal(surface.removedVertices, 0);
  assert.equal(surface.maxDepthMm, 0);
  assert.equal(surface.revision, 0);
  assert.equal(Object.hasOwn(surface, 'collisionJournal'), false);

  const narrowCut = scene.inspectNonCuttingToolSweep(first, { ...cuttingLast, toolRadius: .25 },
    { spatialStepMm: 1, cutting: true });
  assert.equal(narrowCut.status, 'collision');
  assert.deepEqual([...surface.values], before);
});
