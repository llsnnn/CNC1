import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Box3, Group, Matrix4, MeshStandardMaterial, Scene } from 'three';
import { resolveMillAssembly } from '../mill-cutter.js';
import { MachineScene } from '../scene.js';
import { interpretSinumerik } from '../sinumerik.js';
import { SparseVoxelStock } from '../sparse-voxel.js';
import { inspectToolStockContacts } from '../tool-collision.js';

const assembly = { shankDiameter: 9, holderDiameter: 30, holderStart: 19 };
const geometry = { shape: 'flat', radius: 2, cuttingLength: 8, physicalLength: 4, assembly };
const near = (value, expected) => assert.ok(Math.abs(value - expected) < .0001, `${value} ≠ ${expected}`);

function testScene() {
  const material = new MeshStandardMaterial();
  return Object.assign(Object.create(MachineScene.prototype), {
    tool: new Group(), scene: new Scene(), system: 'five-axis', toolChange: {},
    materials: { cutter: material, steel: material, accent: material, dark: material },
    invalidate() {},
  });
}

test('实测总成的显示范围与碰撞体共用尺寸，且只有有效刃长参与切削', () => {
  const scene = testScene();
  scene.makeTool(1, geometry);
  scene.tool.updateMatrixWorld(true);
  const tool = scene.tool;
  assert.equal(tool.userData.assemblySource, 'measured');
  assert.equal(tool.userData.mountOffsetY, 334 + 4 * 2.1);
  assert.equal(tool.userData.profile.cuttingLength, 8);
  const components = tool.userData.nonCuttingProfile;
  assert.deepEqual(components.map(({ role, lower, radius }) => [role, lower, radius]), [['shank', 8, 4.5], ['holder', 19, 15]]);
  for (const { role, lower, upper, radius } of components) {
    const box = new Box3().setFromObject(tool.getObjectByName(`mill-tool-${role}`));
    near(box.min.y / 2.1, lower);
    near(box.max.y / 2.1, upper);
    near(box.max.x / 2.1, radius);
  }
  const stock = new SparseVoxelStock({ width: 40, length: 40, depth: 40, resolution: .5 });
  stock.cutSegment([0, 0, -25], [2, 0, -25], geometry);
  assert.equal(stock.isSolidAt([0, 0, -21]), false, '刃长内去料');
  assert.equal(stock.isSolidAt([0, 0, -16]), true, '有效刃长外保留');
  const contact = inspectToolStockContacts({ voxelStock: stock, stockMatrixWorld: new Matrix4(),
    toolMatrixWorld: new Matrix4().makeTranslation(0, -25 * 2.1, 0), workOriginSceneY: 0, components });
  assert.equal(contact.status, 'collision');
  assert.deepEqual(contact.contacts.map(row => [row.component, row.componentRadiusMm]), [['shank', 4.5], ['holder', 15]]);
});

test('没有实测尺寸的旧刀具继续使用历史分段几何；非法尺寸可显式诊断', () => {
  const scene = testScene();
  scene.makeTool(1, { ...geometry, assembly: undefined });
  assert.equal(scene.tool.userData.assemblySource, 'default');
  assert.equal(scene.tool.userData.nonCuttingProfile.length, 4);
  near(scene.tool.userData.nonCuttingProfile[0].radius, 1.8);
  near(scene.tool.userData.nonCuttingProfile[1].lower, 182 / 2.1 + 4);
  for (const holderStart of [7.9, 999, Infinity]) {
    assert.equal(resolveMillAssembly({ ...geometry, assembly: { ...assembly, holderStart } }).source, 'invalid');
  }
});

test('D2 与 D1 共用 T 级总成，同时分别保存有效刃长和编译快照', () => {
  const input = { ...assembly };
  const result = interpretSinumerik('D2\nG1 Z-10 F100\nD1\nG1 Z-20', {
    start: [0, 0, 50], tools: { 1: { ...geometry, assembly: input, edges: { 2: { cuttingLength: 12 } } } },
  });
  assert.equal(result.issue, null);
  input.holderDiameter = 99;
  for (const [line, length] of [[1, 12], [3, 8]]) {
    const point = result.points.find(point => point.line === line);
    assert.deepEqual(point.toolGeometry.assembly, assembly);
    assert.equal(point.toolGeometry.cuttingLength, length);
    assert.equal(resolveMillAssembly(point.toolGeometry).components[0].lower, length);
  }
});
