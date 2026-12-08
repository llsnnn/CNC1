// 日期：2026-11-21；执行者：Codex。验证 T 级刀具与 D 刀沿参数隔离。
import test from 'node:test';
import assert from 'node:assert/strict';
import { interpretSinumerik } from '../sinumerik.js';

test('D2 使用独立几何，切回 D1 后恢复 T 级默认值', () => {
  const result = interpretSinumerik(`T1 D2 M6
G1 Z-10 F100
D1
G1 Z-20`, {
    start: [0, 0, 50],
    tools: { 1: { radius: 2, length: 10, physicalLength: 10,
      edges: { 2: { radius: 4, length: 25, physicalLength: 25 } } } },
  });

  assert.equal(result.issue, null);
  const edgeTwo = result.points.find(point => point.line === 0 && !point.anchor);
  const edgeOne = result.points.find(point => point.line === 2 && !point.anchor);
  assert.equal(edgeTwo.modal.d, 2);
  assert.equal(edgeTwo.toolGeometry.radius, 4);
  assert.equal(edgeTwo.toolGeometry.physicalLength, 25);
  assert.equal(edgeOne.modal.d, 1);
  assert.equal(edgeOne.toolGeometry.radius, 2);
  assert.equal(edgeOne.toolGeometry.physicalLength, 10);
});

test('未配置的 D 刀沿返回明确诊断', () => {
  const result = interpretSinumerik('D2', { tools: { 1: { radius: 2, physicalLength: 0 } } });
  assert.match(result.issue, /T1 未配置刀沿 D2/);
});
