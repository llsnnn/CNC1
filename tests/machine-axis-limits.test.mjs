// 日期：2026-11-23；执行者：Codex。核对各机型限位与实际运动使用的坐标。
import assert from 'node:assert/strict';
import test from 'node:test';
import { machineMotionSlices, normalizeMachineAxisLimits, validateMachineAxisMotion } from '../machine-configurations.js';
import { DMG75_SIMULATION_KINEMATICS as kinematics } from '../dmg75-kinematics.js';
import { defaultControllerData, interpretProgram } from '../nc.js';
import { interpretSinumerik } from '../sinumerik.js';

const bound = (min, max, unit = 'mm') => ({ min, max, unit, source: '仿真回归测量值' });
const limits = (axis, min, max) => ({ [axis]: bound(min, max, 'ABC'.includes(axis) ? 'deg' : 'mm') });

test('四机型可逐轴配置，单位、上下界、来源和未注册轴均校验', () => {
  const models = ['mill-original', 'turn-original', 'haas-mill', 'dmg75-sinumerik-5x'];
  for (const model of models) {
    assert.deepEqual(normalizeMachineAxisLimits(model), {});
    const config = limits('X', -20, 10);
    const result = normalizeMachineAxisLimits(model, config);
    assert.deepEqual(result, config);
    assert.notEqual(result.X, config.X);
    for (const wrong of [bound(1, 1), bound(NaN, 1), bound(1, Infinity), bound(-1, 1, 'deg'), { ...bound(-1, 1), source: ' ' }]) {
      assert.throws(() => normalizeMachineAxisLimits(model, { X: wrong }));
    }
  }
  assert.throws(() => normalizeMachineAxisLimits('turn-original', limits('Y', 0, 1)), /未配置 Y/);
  assert.throws(() => normalizeMachineAxisLimits('mill-original', limits('A', 0, 1)), /未配置 A/);
  assert.deepEqual(normalizeMachineAxisLimits(models[3], limits('C', -200, 300)), limits('C', -200, 300));
});

test('车床按含实物刀具偏移的直径坐标检查，铣床按主轴坐标检查', () => {
  const data = defaultControllerData('turn');
  data.tools[1].physicalX = 12;
  const path = interpretProgram('G0 X48 Z0\nG0 X66', 'turn', { start:[48, 0, 0], data, events:true });
  assert.equal(path.issue, null);
  assert.ok(path.points.at(-1).machine[0] > 60);
  assert.throws(() => validateMachineAxisMotion(path.points, limits('X', 0, 61)), /第 2 行.*X 轴/);
  assert.doesNotThrow(() => validateMachineAxisMotion(path.points, limits('X', 0, 100)));
  const mill = interpretProgram('G0 Z60', 'mill', {start:[0, 0, 50], events:true});
  assert.equal(mill.issue, null);
  for (const model of ['haas-mill', 'mill-original']) {
    const registered = normalizeMachineAxisLimits(model, limits('Z', 0, 55));
    assert.throws(() => validateMachineAxisMotion(mill.points, registered), /Z 轴机床坐标 60/);
  }
});

test('五轴按 SUPA 原点和实际物理刀长求 MCS，检查回转角、换刀抬升和空配置', () => {
  const options = { machineOrigin:[10, 20, 100], toolChangeLiftMm:45 };
  const initial = { p:[10, 20, 90], rotary:{A:0, C:0}, toolLength:10 };
  const next = { p:[11, 20, 77], rotary:{A:25, C:0}, toolLength:23, line:1 };
  assert.doesNotThrow(() => validateMachineAxisMotion([initial, next], limits('Z', -1, 1), options));
  assert.throws(() => validateMachineAxisMotion([initial, next], limits('A', -20, 20), options), /第 2 行.*25 deg/);
  assert.throws(() => validateMachineAxisMotion([initial, {...next, toolChange:{}}], limits('Z', -1, 30), options), /换刀抬升.*45 mm/);
  assert.doesNotThrow(() => validateMachineAxisMotion([{p:[1e7, 0, 0]}], {}));
});

test('TRAORI 两个端点合法、TCP 中途越界，跨第 4096 点时仍给出相同源行', () => {
  const result = interpretSinumerik('TRAORI\nG1 X40 Y0 Z0 C180 F600', {start:[40, 0, 0]});
  assert.equal(result.issue, null);
  const end = result.points.at(-1), start = result.points.at(-2);
  const bounds = limits('Y', -1, 35);
  const options = { machineOrigin:[0, 0, 0], interpolatePose: kinematics.interpolatePose };
  for (const p of [start, end]) assert.doesNotThrow(() => validateMachineAxisMotion([p], bounds, options));
  assert.ok(Math.abs(kinematics.interpolatePose(start, end, .5).point[1] - 40) < 1e-8);
  assert.throws(() => validateMachineAxisMotion([start, end], bounds, options), /第 2 行 TCP 插补途中.*Y 轴/);
  const padded = [...Array(4096).fill(start), end];
  const slices = [...machineMotionSlices(padded)];
  assert.equal(slices.length, 2);
  assert.doesNotThrow(() => validateMachineAxisMotion(slices[0].points, bounds, options));
  assert.throws(() => validateMachineAxisMotion(slices[1].points, bounds, options), /第 2 行 TCP 插补途中.*Y 轴/);
});
