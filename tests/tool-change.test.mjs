// 日期：2026-11-17；执行者：Codex。验证换刀指令与机械坐标、刀长补偿的契约。
import test from 'node:test';
import assert from 'node:assert/strict';
import { interpretProgram, defaultControllerData } from '../program.js';

const good = (code, options = {}) => {
  const result = interpretProgram(code, 'mill', { events: true, start: [0, 0, 50], ...options });
  assert.equal(result.issue, null);
  return result;
};

test('改刀型后 T2 可按平底去料，T12 可按球头去料', () => {
  const data = defaultControllerData('mill');
  data.tools[2].shape = 'flat';
  data.tools[12].shape = 'ball';
  data.tools[12].radius = 2.125;
  const {points} = good('T2 M6\nG1 X2 F100\nT12 M6\nG1 X5', {data});
  assert.equal(points.find(p=>p.line===1).toolShape,'flat');
  assert.equal(points.at(-1).toolShape,'ball');
  assert.equal(points.at(-1).toolRadius,2.125);
});

test('T 单独预选不改变当前刀具、刀位与主轴状态', () => {
  const result = good('S1200M3\nT2');
  const before = result.points.find(point => point.line === 0 && !point.anchor);
  const selected = result.points.find(point => point.line === 1);
  assert.equal(result.modal.tool, 1);
  assert.equal(result.modal.pendingTool, 2);
  assert.equal(selected.tool, 1);
  assert.deepEqual(selected.p, before.p);
  assert.equal(selected.spindle, 1);
  assert.equal(selected.toolChange, undefined);
  assert.equal(result.blocks[1].toolChange, undefined);
});

test('预选后 M6 应换到目标刀号并停止主轴', () => {
  const result = good('T2\nM6');
  const changed = result.points.find(point => point.line === 1);
  assert.equal(result.modal.tool, 2);
  assert.equal(changed.tool, 2);
  assert.equal(changed.spindle, 0);
  assert.equal(changed.noCut, true);
  assert.ok(result.blocks[1].events.some(event => event.type === 'tool' && event.tool === 2));
  assert.deepEqual(result.blocks[1].toolChange, { fromTool: 1, toTool: 2 });
  assert.deepEqual(changed.toolChange, { fromTool: 1, toTool: 2 });
});

test('不同实际刀长换刀保持主轴机械量，事件不形成虚假的进给时长', () => {
  const data = defaultControllerData();
  data.tools[1].physicalLength = 40;
  data.tools[2].physicalLength = 80;
  const result = good('T2\nM6\nG0X10', { data });
  assert.deepEqual(result.points[0].machine, [0, 0, 90], '锚点须使用换刀前的实际刀长');
  const before = result.points.find(point => point.line === 0 && !point.anchor);
  const changed = result.points.find(point => point.line === 1);
  assert.deepEqual(changed.machine, before.machine);
  assert.equal(changed.p[2], before.p[2] - 40);
  assert.equal(changed.noCut, true);
  assert.ok(changed.duration <= .031, `M6 事件不应按40mm刀长差计算为 ${changed.duration} 秒轴进给`);
});

test('同刀 M6 不重复换刀，车床只在实际刀位改变时输出换刀任务', () => {
  assert.equal(good('T1M6').points.find(point => !point.anchor).toolChange, undefined);
  const turn = interpretProgram('T0202\nT0203', 'turn', { events: true, start: [100, 0, 100] });
  assert.equal(turn.issue, null);
  assert.deepEqual(turn.points.find(point => point.line === 0 && !point.anchor).toolChange, { fromTool: 1, toTool: 2 });
  assert.equal(turn.points.find(point => point.line === 1).toolChange, undefined);
});
