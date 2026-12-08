// 日期：2026-11-23；执行者：Codex。单姿态三角面交叉、包含、缓存和开放表面边界。
import assert from 'node:assert/strict';
import test from 'node:test';
import { BoxGeometry, Mesh } from 'three';
import { inspectCadPairs } from '../cad-interference.js';
const cube = (size, x = 0) => {
  const m = new Mesh(new BoxGeometry(size,size,size));
  m.position.x = x;
  return m;
};
test('世界包围盒分离时不创建树；表面相交复用索引', () => {
  const a = cube(4), b = cube(4, 12);
  assert.deepEqual([inspectCadPairs([a],[b]).status, a.geometry.boundsTree], ['clear', undefined]);
  b.position.x = 2; b.rotation.y = .33;
  const first = inspectCadPairs([a],[b]);
  assert.equal(first.contacts[0].kind, 'surface');
  assert.equal(first.builtTrees, 2);
  assert.equal(inspectCadPairs([a],[b]).builtTrees, 0);
});
test('封闭网格互换顺序均检出包含，开口容器保留未知状态', () => {
  const large = cube(12), small = cube(2);
  assert.equal(inspectCadPairs([large],[small]).contacts[0].kind,'contained');
  assert.equal(inspectCadPairs([small],[large]).contacts[0].kind,'contained');
  const open = cube(12); open.geometry.setIndex([...open.geometry.index.array.slice(6)]);
  open.geometry.clearGroups();
  const result = inspectCadPairs([small],[open]);
  assert.equal(result.status,'uncertain');
  assert.equal(result.uncertain.length, 1);
});
