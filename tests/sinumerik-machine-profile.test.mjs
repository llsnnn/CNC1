// 日期：2026-11-23；执行者：Codex。验证 840D 语义可注入不同机床运动学。
import assert from 'node:assert/strict';
import test from 'node:test';
import { interpretSinumerik } from '../sinumerik.js';

const translatedMachine = {
  modelId: 'test-five-axis-machine',
  rotaryAxes: ['A', 'C'],
  machineTipFromPartTip(point) { return [point[0] + 100, point[1] + 20, point[2] - 5]; },
  partTipFromMachineTip(point) { return [point[0] - 100, point[1] - 20, point[2] + 5]; },
  rotaryForToolDirection() { return { A: 0, B: 0, C: 0 }; },
  toolAxisFromRotary() { return [0, 0, 1]; },
  toolDirectionInPart() { return [0, 0, 1]; },
};

test('同一 840D 语义可使用注入的机床运动学适配器', () => {
  const result = interpretSinumerik('TRAORI\nG1 X10 Y0 Z-5 F200', {
    start: [0, 0, 0],
    machineKinematics: translatedMachine,
  });
  assert.equal(result.issue, null);
  assert.equal(result.machineModelId, 'test-five-axis-machine');
  assert.deepEqual(result.points.at(-1).p, [110, 20, -10]);
  assert.deepEqual(result.points.at(-1).toolAxis, [0, 0, 1]);
});

test('配置了不完整的机床运动学适配器时返回可读诊断', () => {
  const result = interpretSinumerik('G1 X10', {
    machineKinematics: { modelId: 'incomplete-machine', rotaryAxes: ['A', 'C'] },
  });
  assert.match(result.issue, /机床运动学配置缺少函数/);
  assert.equal(result.machineModelId, 'incomplete-machine');
});

test('机床运动学适配器不能声明非法回转轴', () => {
  const result = interpretSinumerik('G1 X10', {
    machineKinematics: { ...translatedMachine, rotaryAxes: ['Q'] },
  });
  assert.match(result.issue, /回转轴列表无效/);
});
