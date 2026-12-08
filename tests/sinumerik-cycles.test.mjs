import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveDrillCycle } from '../sinumerik-cycles.js';

const state = { startZ: 49, spindle: 1, feed: 200, rpm: 1000 };
const feedHeights = steps => steps.filter(step => !step.rapid && !step.dwell).map(step => +step.z.toFixed(4));

test('点钻接受原始循环并支持英寸相对孔深与按圈停留', () => {
  assert.deepEqual(resolveDrillCycle('CYCLE82', [2, 0, 2, -1.3, undefined, 1], state), [
    { z: 2, rapid: true },
    { z: -1.3, rapid: false, feed: 200 },
    { z: -1.3, rapid: false, dwell: 1, noCut: true },
    { z: 2, rapid: true, feed: 200 },
  ]);
  const steps = resolveDrillCycle('cycle82', [1, .5, .125, undefined, -.5, -5], { ...state, unitScale: 25.4 });
  assert.deepEqual(steps.map(step => step.z), [15.875, 0, 0, 25.4]);
  assert.equal(steps[2].dwell, .3);
});

test('原始啄钻的各次进给、排屑退回、重入高度和末孔停留', () => {
  const steps = resolveDrillCycle('CYCLE83', [2, 0, 2, -22.5022, , , 2, 0, 1, , 1, 1, , 0], state);
  assert.deepEqual(feedHeights(steps), [-2, -4, -6, -8, -10, -12, -14, -16, -18, -20, -21.2511, -22.5022]);
  assert.equal(steps.filter(step => step.dwell === 1).length, 12);
  assert.equal(steps.filter(step => step.rapid && step.z === 2).length, 13);
  assert.equal(steps.find(step => step.rapid && step.z < 0).z, -1.4);
  assert.deepEqual(steps.at(-1), { z: 2, rapid: true, feed: 200 });
});

test('断屑仅局部抬刀，绝对首啄及首段进给倍率随参数变化', () => {
  const steps = resolveDrillCycle('CYCLE83', [6, 1, 2, -16, , -5, , -0.5, , , .5, 0, , 2, 1], state);
  assert.deepEqual(feedHeights(steps), [-5, -8, -10, -12, -14, -16]);
  assert.deepEqual(steps.slice(0, 4), [
    { z: 3, rapid: true },
    { z: -5, rapid: false, feed: 100 },
    { z: -4, rapid: true },
    { z: -8, rapid: false, feed: 200 },
  ]);
  assert.equal(steps.at(-1).z, 6);
});

test('线性递减啄深遇到不足一啄的末段直接钻到孔底', () => {
  const steps = resolveDrillCycle('CYCLE83', [2, 0, 1, -18, , , 10, 2, 0, , 1, 1], state);
  assert.deepEqual(feedHeights(steps), [-10, -18]);
  const withFinalDwell = resolveDrillCycle('CYCLE83', [2, 0, 1, -18, , , 10, 2, 1, , 1, 1, , , , 2], state);
  assert.deepEqual(withFinalDwell.filter(step => step.dwell).map(step => step.dwell), [1, 2]);
  const proportional = resolveDrillCycle('CYCLE83', [2, 0, 1, -18, , , 10, -.5], state);
  assert.deepEqual(feedHeights(proportional), [-10, -15, -17.5, -18]);
  assert.throws(() => resolveDrillCycle('CYCLE83', [2, 0, 1, -22, , , 10, -.5], state), /递减比例无法达到孔底/);
});

test('攻丝以源导程同步进退刀并切换主轴，退出后恢复进给和转速', () => {
  for (const [pitch, axisFeed] of [[1, 600], [.002, 1.2]]) {
    const steps = resolveDrillCycle('CYCLE84', [2, 0, 2, -21, , 1, 3, , pitch, , 600, 0, , 0], state);
    assert.deepEqual(steps, [
      { z: 2, rapid: true },
      { z: -21, rapid: false, feed: axisFeed, spindle: 1, rpm: 600, noCut: true, synchronizedSpindle: true },
      { z: -21, rapid: false, spindle: 0, dwell: 1, noCut: true },
      { z: 2, rapid: false, feed: axisFeed, spindle: -1, rpm: 600, noCut: true, synchronizedSpindle: true },
      { z: 2, rapid: true, feed: 200, spindle: 1, rpm: 1000, noCut: true },
    ]);
  }
  const steps = resolveDrillCycle('CYCLE84', [2, 0, .2, undefined, 3, 0, 5, , -.125, , 600, 300, , 1], { ...state, unitScale: 25.4 });
  assert.deepEqual(steps.slice(1).map(step => [step.feed, step.spindle, step.rpm]), [[75, -1, 600], [37.5, 1, 300], [200, 0, 1000]]);
  const inchThread = resolveDrillCycle('CYCLE84', [.4, 0, .1, -.25, , , 5, , 20, , 600, , , 2], { ...state, unitScale: 25.4 });
  assert.deepEqual(inchThread[1], { z: -6.35, rapid: false, feed: 762, spindle: 1, rpm: 600, noCut: true, synchronizedSpindle: true });
});

test('分步攻丝能够局部退让断屑或回到安全平面排屑', () => {
  const parameters = [3, 0, 2, -14, , .5, 5, , 1.25, , 600, 300, , 0, 0, 1, 6, 1.5];
  const relief = resolveDrillCycle('CYCLE84', parameters, state);
  assert.deepEqual(relief.filter(step => step.synchronizedSpindle).map(step => [step.z, step.spindle, step.feed]), [
    [-6, 1, 750], [-4.5, -1, 375], [-10, 1, 750], [-8.5, -1, 375], [-14, 1, 750], [2, -1, 375],
  ]);
  const evacuation = resolveDrillCycle('CYCLE84', parameters.slice(0, 15).concat(2, 6), state);
  assert.deepEqual(evacuation.filter(step => step.spindle === -1).map(step => step.z), [2, 2, 2]);
  assert.equal(evacuation.filter(step => step.dwell === .5).length, 5);
  assert.deepEqual(evacuation.at(-1), { z: 3, rapid: true, feed: 200, rpm: 1000, spindle: 0, noCut: true });
});

test('缺损、冲突、越界和未配置循环选项给出有意义的错误', () => {
  assert.throws(() => resolveDrillCycle('CYCLE82', [2, 0, 2, -2, 3], state), /DP 与相对孔深 DPR/);
  assert.throws(() => resolveDrillCycle('CYCLE82', [2, 0, 2, -2, , , 2], state), /第 7 个参数/);
  assert.throws(() => resolveDrillCycle('CYCLE82', [2, 0, 2, -2], { ...state, spindle: 0 }), /主轴转速和方向/);
  assert.throws(() => resolveDrillCycle('CYCLE83', [2, 0, 1, -8], state), /第一啄 FDEP 或 FDPR/);
  assert.throws(() => resolveDrillCycle('CYCLE83', [2, 0, 1, -300, , , .01], state), /步数超过 10000/);
  assert.throws(() => resolveDrillCycle('CYCLE84', [2, 0, 1, -8, , , 3, , 0, , 600], state), /非零导程 PIT/);
  assert.throws(() => resolveDrillCycle('CYCLE84', [2, 0, 1, -8, , , 3, , 1, 45, 600], state), /起始主轴定向 POSS/);
});
