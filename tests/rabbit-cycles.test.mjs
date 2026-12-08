import assert from 'node:assert/strict';
import test from 'node:test';
import { expandRabbitCycle } from '../tools/rabbit_cycles.mjs';

const pose = { X: -11.285, Y: 9.195, Z: 49, A: 0, C: 0 };

test('点钻到绝对孔底，按秒停留后快退', () => {
  const steps = expandRabbitCycle('MCALL CYCLE82(2.,0.,2.,-1.3,,1.)', pose, 200, 1500);
  assert.deepEqual(steps, [
    { motion: 0, Z: 2 }, { motion: 1, Z: -1.3, feed: 200 }, { dwell: 1 }, { motion: 0, Z: 2, feed: 200 },
  ]);
});

test('啄钻全退排屑后从前次深度以上快进，终点精确等于指定孔底', () => {
  const steps = expandRabbitCycle('MCALL CYCLE83(2.,0.,2.,-22.5022,,,2.,0.,1.,,1.,1,,0.)', pose, 200, 1000);
  const feeds = steps.filter(step => step.motion === 1);
  assert.deepEqual(feeds.map(step => +step.Z.toFixed(4)), [-2, -4, -6, -8, -10, -12, -14, -16, -18, -20, -21.2511, -22.5022]);
  assert.ok(feeds.every(step => step.feed === 200));
  assert.equal(steps.filter(step => step.dwell === 1).length, feeds.length);
  assert.equal(steps.filter(step => step.motion === 0 && step.Z === 2).length, feeds.length + 1);
  assert.equal(steps.find(step => step.motion === 0 && step.Z < 0).Z, -1.4);
  assert.deepEqual(steps.at(-1), { motion: 0, Z: 2, feed: 200 });
});

test('攻丝保持程序螺距，孔底停转，反转同步退刀，最后恢复原进给', () => {
  for (const [pitch, priorFeed, axisFeed] of [[1, 600, 600], [0.002, 1, 1.2]]) {
    const steps = expandRabbitCycle(`MCALL CYCLE84(2.,0.,2.,-21.,,1.,3,,${pitch},,600.,0.,,0)`, pose, priorFeed, 600);
    assert.deepEqual(steps, [
      { motion: 0, Z: 2 }, { motion: 1, Z: -21, feed: axisFeed, spindle: 1, rpm: 600 },
      { motion: 0, Z: -21, spindle: 0 }, { dwell: 1 },
      { motion: 1, Z: 2, feed: axisFeed, spindle: -1, rpm: 600 }, { motion: 0, Z: 2, feed: priorFeed, spindle: 1, rpm: 600 },
    ]);
  }
});

test('不同的退刀模式、非垂直孔或未设进给明确报错', () => {
  const cycle = 'MCALL CYCLE82(2.,0.,2.,-1.3,,1.)';
  assert.throws(() => expandRabbitCycle(cycle, { ...pose, A: 20 }, 200, 1500), /转台垂直/);
  assert.throws(() => expandRabbitCycle(cycle, pose, 0, 1500), /进给/);
  assert.throws(() => expandRabbitCycle('MCALL CYCLE83(2.,0.,2.,-20,,,2.,0.,1.,,1.,0,,0.)', pose, 200, 1000), /全退排屑/);
});
