// 日期：2026-11-23；执行者：Codex。检查夹具和刀具包络的相交、包含及工件系方向。
import test from 'node:test';
import assert from 'node:assert/strict';
import { CylinderGeometry, Mesh, SphereGeometry, Vector3 } from 'three';
import { axialMeshSections, inspectFixtureContacts, inspectLinearFixtureSweep, normalizeFixtureBoxes, prepareFixtureBoxes } from '../fixture-collision.js';

const sections = [
  { role: 'cutter', lower: 0, upper: 5, radius: 2 },
  { role: 'shank', lower: 5, upper: 30, radius: 1.8 },
  { role: 'holder', lower: 30, upper: 45, radius: 5 },
];
const probe = (center, size, dir = [0, 0, 1]) => inspectFixtureContacts(
  prepareFixtureBoxes([{ center, size }]), new Vector3(), new Vector3(...dir), sections);

test('旧工作区默认无夹具，尺寸和坐标必须为有效的毫米数', () => {
  assert.deepEqual(normalizeFixtureBoxes(), []);
  for (const boxes of [null, {}, [{ center: [1, 0], size: [1, 2, 3] }], [{ center: [0, 0, 0], size: [1, -1, 2] }]]) {
    assert.throws(() => normalizeFixtureBoxes(boxes), /夹具/);
  }
});

test('切削刃、刀杆、刀柄均可检出，包括两个方向的完全包含', () => {
  for (const [z, part] of [[2, 'cutter'], [12, 'shank'], [40, 'holder']]) {
    assert.equal(probe([0, 0, z], [.2, .2, .2]).contacts[0].component, part);
  }
  assert.equal(probe([0, 0, 15], [120, 120, 120]).status, 'collision');
});

test('工件系刀轴可随 A/C 改变，已分离的包络保持净空', () => {
  assert.equal(probe([20, 0, 0], [1, 1, 1], [1, 0, 0]).contacts[0].component, 'shank');
  assert.equal(probe([20, 0, 0], [1, 1, 1]).status, 'clear');
  assert.equal(probe([2.5, 0, 2], [1, 1, 1]).status, 'collision');
  assert.equal(probe([2.6, 0, 2], [1, 1, 1]).status, 'clear');
});

test('三轴按实际球头与锥台网格取包络，刀长只缩放轴向', () => {
  const sphere = new Mesh(new SphereGeometry(8));
  sphere.position.y = 8;
  const profile = axialMeshSections(sphere, 'cutter', 2, 1.5);
  assert.equal(profile[0].lower, 0);
  assert.equal(profile.at(-1).upper, 12);
  assert.equal(Math.max(...profile.map(p => p.radius)), 4);
  assert.ok(profile[0].radius < 2);
  const holder = new Mesh(new CylinderGeometry(5, 7, 12));
  holder.position.y = 21;
  const frustum = axialMeshSections(holder, 'holder', 2, 1.5);
  assert.deepEqual([frustum[0].lower, frustum.at(-1).upper, frustum[0].radius], [11.25, 20.25, 3.5]);
});

test('固定刀轴长段连续扫掠识别中途薄夹具、完全包含和间隙', () => {
  const boxes = prepareFixtureBoxes([{ center: [.123, 0, 1], size: [.001, 1, 1] }]);
  const parts = [{ role: 'cutter', radius: .01, lower: 0, upper: 2 }];
  const from = new Vector3(-100, 0, 0), to = new Vector3(100, 0, 0);
  const hit = inspectLinearFixtureSweep(boxes, from, to, parts);
  assert.equal(hit.status, 'collision');
  assert.equal(hit.collision.contacts[0].component, 'cutter');
  assert.ok(Math.abs(hit.collision.contacts[0].tipPositionMm[0] - .1125) < 1e-7);
  assert.equal(inspectLinearFixtureSweep(boxes, new Vector3(.123, 0, 0), new Vector3(.123, 0, 0), parts).fraction, 0);
  from.y = to.y = .511;
  assert.equal(inspectLinearFixtureSweep(boxes, from, to, parts).status, 'clear');
});

test('三轴圆柱绕过夹具角部保留净空，首次接触为圆弧交点且受轴向重叠约束', () => {
  const boxes = prepareFixtureBoxes([{ center: [0, 0, 1], size: [2, 2, 2] }]);
  const parts = [{ role: 'shank', radius: 10, lower: 0, upper: 2 }];
  const check = (a, b = a) => inspectLinearFixtureSweep(boxes, new Vector3(...a), new Vector3(...b), parts);
  assert.equal(check([10.5, 5.3, 0]).status, 'clear');
  assert.equal(check([10.5, 5.3, 0], [10.2, 5.3, 0]).status, 'clear');
  const hit = check([20, 7, 0], [0, 7, 0]);
  assert.ok(Math.abs(hit.fraction - .55) < 1e-12);
  assert.deepEqual(hit.collision.contacts[0].tipPositionMm, [9, 7, 0]);
  assert.equal(check([20, 7, 0], [0, 7, 4]).status, 'clear');
  assert.equal(check([0, 11, 0], [2, 11, 0]).fraction, 0);
  assert.equal(check([20, 11, 0], [-20, 11, 0]).fraction, 19 / 40);
  assert.equal(check([11.1, 7, 0], [12, 7, 0]).status, 'clear');
});
