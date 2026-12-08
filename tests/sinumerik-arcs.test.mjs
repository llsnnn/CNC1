// 日期：2026-11-23；执行者：Codex。校验平面选择、圆心语义及弦段回放。
import assert from 'node:assert/strict';
import test from 'node:test';
import { interpretSinumerik, interpretSinumerikAsync } from '../sinumerik.js';

const near = (actual, expected, tolerance = 1e-8) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} 应接近 ${expected}`);

test('三个平面的顺、逆圆弧具有正确正向、弧长、端点与单段结束标志', () => {
  const planes = [
    { plane: 17, axes: [0, 1], start: [10, 0, 2], end: [0, 10, 2], words: 'X0 Y10 I-10' },
    { plane: 18, axes: [2, 0], start: [0, 2, 10], end: [10, 2, 0], words: 'Z0 X10 K-10' },
    { plane: 19, axes: [1, 2], start: [2, 10, 0], end: [2, 0, 10], words: 'Y0 Z10 J-10' },
  ];
  for (const { plane, axes: [a, b], start, end, words } of planes) {
    for (const motion of [2, 3]) {
      const run = interpretSinumerik(`G${plane} G${motion} ${words} F60 S100 M3`, { start });
      assert.equal(run.issue, null);
      const path = run.points.slice(1);
      assert.ok(path.length > 2);
      assert.equal(Math.sign(path[0].p[b]), motion === 2 ? -1 : 1);
      assert.equal(path.filter(point => point.blockEnd).length, 1);
      assert.ok(path.at(-1).blockEnd);
      assert.ok(path.every(point => !point.noCut && !point.rapid && point.line === 0));
      assert.equal(run.blocks.flatMap(block => block.events).filter(e => e.type === 'spindle').length, 1);
      for (const { p } of path) near(Math.hypot(p[a], p[b]), 10);
      near(run.totalSeconds, 10 * Math.PI / 2 * (motion === 2 ? 3 : 1));
      assert.deepEqual(path.at(-1).p, end);
    }
  }
});

test('CR 正负选择短弧或长弧，半圆和完整圆按手册区分', () => {
  const opts = { start: [1, 0, 5] };
  for (const [radius, seconds] of [[1, Math.PI / 2], [-1, 3 * Math.PI / 2]]) {
    const result = interpretSinumerik(`G3 X0 Y1 CR=${radius} F60`, opts);
    assert.equal(result.issue, null);
    near(result.totalSeconds, seconds);
  }
  const half = interpretSinumerik('G2 X-1 Y0 CR=1 F60', opts);
  assert.equal(half.issue, null);
  near(half.totalSeconds, Math.PI);
  for (const source of ['G2 I-1', 'G2 X1 Y0 I-1', 'G91 G2 X0 Y0 I-1']) {
    const result = interpretSinumerik(source + ' F60', opts);
    assert.equal(result.issue, null);
    near(result.totalSeconds, 2 * Math.PI);
    assert.deepEqual(result.points.at(-1).p, opts.start);
  }
});

test('G91 只影响终点，IJK 起点增量与 AC 绝对圆心、单位、变量和 G55 保持一致', () => {
  const options = { start: [27.4, 3, 5], workOffsets: { 55: [2, 3, 0] } };
  const values = signature => {
    const result = interpretSinumerik('DEF REAL _RAD=1\nG55 G700 G91\n' + signature, options);
    assert.equal(result.issue, null);
    near(result.totalSeconds, Math.PI / 2 * 60);
    near(result.points.at(-1).p[0], 2);
    near(result.points.at(-1).p[1], 28.4);
    return result.points.at(Math.floor(result.points.length / 2)).p;
  };
  const center = values('G3 X-1 Y1 I=-_RAD F1');
  for (const source of ['G3 X-1 Y1 I=AC(0) J=AC(0) F1', 'G3 X-1 Y1 I=IC(-_RAD) F1']) {
    const same = values(source);
    same.forEach((value, index) => near(value, center[index]));
  }
  values('G3 X-1 Y1 CR=[_RAD] F1');
});

test('分批解释与同步解释产生相同圆弧；精确停只加在整段末尾，模态圆弧可用于下一段', async () => {
  const program = 'G60 G601\nG3 X0 Y1 I-1 F60\nX-1 Y0 J-1\nG1 X0';
  const opts = { start: [1, 0, 0] };
  const result = interpretSinumerik(program, opts);
  assert.equal(result.issue, null);
  for (const line of [1, 2]) {
    assert.equal(result.points.filter(p => p.line === line && p.exactStop).length, 1);
    assert.equal(result.points.filter(p => p.line === line && p.blockEnd).length, 1);
  }
  assert.deepEqual(await interpretSinumerikAsync(program, opts), result);
});

test('刚性程序框架映射平面圆弧；大半径全圆的实际弦高受控并允许异步取消', async () => {
  const frame = interpretSinumerik('TRANS X20 Y5\nAROT Z90\nG0 X1 Y0 Z2\nG3 X0 Y1 I-1');
  assert.equal(frame.issue, null);
  near(frame.points.at(-1).p[0], 19);
  near(frame.points.at(-1).p[1], 5);
  const options = { start: [10000, 0, 0] };
  const large = interpretSinumerik('G3 I-10000 F1000', options);
  assert.equal(large.issue, null);
  assert.ok(large.points.length > 512);
  for (let n = 1; n < large.points.length; n++) {
    const a = large.points[n - 1].p, b = large.points[n].p;
    const midRadius = Math.hypot((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    assert.ok(10000 - midRadius <= .010000001);
  }
  const controller = new AbortController();
  const pending = interpretSinumerikAsync('G3 I-10000 F1000', { ...options, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, error => error.name === 'AbortError');
});

test('有误和未实现组合产生源行诊断，并清除全部候选刀轨', () => {
  for (const block of ['G2 X10', 'G3 X1 Y0 CR=1', 'G3 X100 Y0 CR=1', 'G3 X0 Y1 CR=1 I-1',
    'G2 X-1 Y0 CR=-1', 'G3 X0 Y1 I-2', 'G3 X0 Y1 I-1 K0',
    'G3 X0 Y1 I-1 C30', 'G41 G3 X0 Y1 I-1', 'TRAORI G3 X0 Y1 I-1', 'SUPA G3 X0 Y1 I-1',
    'G1 I5', 'G1 G2 X0 I-1', 'G17 G18 G3 X0 Y1 I-1', 'G3 X0 Y1 I-1 AR=90',
    'G18 CYCLE82(2,0,2,-1)']) {
    const result = interpretSinumerik('G0 X1 Y0 Z0\n' + block);
    assert.match(result.issue, /第 2 行/, block);
    assert.equal(result.errorLine, 1);
    assert.deepEqual(result.points, []);
  }
  assert.match(interpretSinumerik('G18', { tools: { 1: { length: 100 } } }).issue, /非零刀长补偿/);
});

test('手册第 233 页的铣削螺旋示例按总转角线性下刀，进给采用三维弧长', () => {
  const start = [27.5, 32.99, -5];
  const result = interpretSinumerik('G17 G3 X20 Y5 Z-20 I=AC(20) J=AC(20) TURN=2 F50', { start });
  assert.equal(result.issue, null);
  const path = result.points;
  const firstAngle = Math.atan2(12.99, 7.5);
  const sweep = 4 * Math.PI + 1.5 * Math.PI - firstAngle;
  let measuredSweep = 0;
  for (let i = 1; i < path.length; i++) {
    const [x, y, z] = path[i].p, [prevX, prevY] = path[i - 1].p;
    const a = Math.atan2(prevY - 20, prevX - 20), b = Math.atan2(y - 20, x - 20);
    let delta = b - a;
    if (delta < 0) delta += 2 * Math.PI;
    measuredSweep += delta;
    near(z, -5 - 15 * measuredSweep / sweep);
  }
  near(measuredSweep, sweep);
  near(result.totalSeconds, Math.hypot(sweep * Math.hypot(12.99, 7.5), 15) * 60 / 50);
  assert.deepEqual(path.at(-1).p, [20, 5, -20]);
});

test('螺旋 G18/G19 以及重合终点保持顺逆、增量单位与附加圈数的逐段性', () => {
  const options = { start: [0, 2, 25.4] };
  const result = interpretSinumerik('DEF INT _TURNS=1\nG700 G91 G18 G2 K-1 Y-.5 TURN=_TURNS F1\nG2 K-1 Y-.5', options);
  assert.equal(result.issue, null);
  const first = result.points.filter(p => !p.anchor && p.line === 1), second = result.points.filter(p => p.line === 2);
  assert.ok(first[0].p[0] < 0);
  near(first.at(-1).p[1], 2 - 12.7);
  near(second.at(-1).p[1], 2 - 25.4);
  near(first.reduce((s, p) => s + p.duration, 0), Math.hypot(4 * Math.PI, .5) * 60);
  near(second.reduce((s, p) => s + p.duration, 0), Math.hypot(2 * Math.PI, .5) * 60);
  const yz = interpretSinumerik('G19 G3 Z1 Y0 X4 J-1 TURN=0 F60', { start: [1, 1, 0] });
  assert.equal(yz.issue, null);
  near(yz.totalSeconds, Math.hypot(Math.PI / 2, 3));
  assert.deepEqual(yz.points.at(-1).p, [4, 0, 1]);
});

test('TURN 验证 0–999 整数、单段生效和不支持的几何组合', async () => {
  for (const block of ['G3 I-1 TURN=-1', 'G3 I-1 TURN=1.5', 'G3 I-1 TURN=1000', 'G3 I-1 TURN=2 TURN=3',
    'G1 X1 TURN=1', 'G3 TURN=1', 'G3 X0 Y1 CR=1 TURN=1', 'TRAORI G3 I-1 Z1 TURN=1',
    'G3 X0 Y1 Z-2 AR=90 TURN=2']) {
    const result = interpretSinumerik('G0 X1 Y0\n' + block);
    assert.match(result.issue, /第 2 行/, block);
    assert.deepEqual(result.points, []);
  }
  const controller = new AbortController();
  const task = interpretSinumerikAsync('G3 I-1 Z-3 TURN=999', { start: [1, 0, 0], signal: controller.signal });
  controller.abort();
  await assert.rejects(task, error => error.name === 'AbortError');
});

test('AR 用终点或圆心描述手册第 222 页的同一圆弧，后一段自计算终点接续', () => {
  const start = [67.5, 80.211, 6], signed = 140.134 * Math.PI / 180;
  const center = [50, 50];
  const end = [center[0] + 17.5 * Math.cos(signed) - 30.211 * Math.sin(signed),
    center[1] + 17.5 * Math.sin(signed) + 30.211 * Math.cos(signed), 6];
  for (const definition of ['X17.203 Y38.029', 'I-17.5 J-30.211', 'I=AC(50) J=AC(50)']) {
    const run = interpretSinumerik('DEF REAL _ANGLE=140.134\nG17 G3 AR=_ANGLE ' + definition + ' F500\nG91 G1 X1', { start });
    assert.equal(run.issue, null);
    const arc = run.points.filter(p => !p.anchor && p.line === 1);
    const last = arc.at(-1).p;
    last.forEach((n, i) => near(n, end[i], .002));
    near(run.points.at(-1).p[0], last[0] + 1);
    for (const point of arc) near(Math.hypot(point.p[0] - 50, point.p[1] - 50), Math.hypot(17.5, 30.211), .002);
    near(arc.reduce((sum, p) => sum + p.duration, 0), Math.hypot(17.5, 30.211) * signed / 500 * 60, .001);
  }
});

test('AR 三平面的 270° 长弧、顺逆方向、英制增量终点和冲突地址', () => {
  for (const [plane, a, b] of [[17,0,1], [18,2,0], [19,1,2]]) {
    const start = [0,0,0]; start[a] = 25.4;
    for (const motion of [2, 3]) {
      const sign = motion === 2 ? 1 : -1;
      const result = interpretSinumerik(`G700 G91 G${plane} G${motion} ${'XYZ'[a]}-1 ${'XYZ'[b]}${sign} AR=270 F1`, { start });
      assert.equal(result.issue, null);
      near(result.totalSeconds, 90 * Math.PI);
      assert.equal(Math.sign(result.points[1].p[b]), -sign);
      for (const point of result.points) near(Math.hypot(point.p[a], point.p[b]), 25.4);
      near(result.points.at(-1).p[b], 25.4 * sign);
    }
  }
  for (const line of ['G3 I-1 AR=0','G3 I-1 AR=360', 'G3 AR=90','G3 I-1 X0 AR=180','G3 X0 CR=1 AR=90',
    'G3 I-1 Z1 AR=45','G3 I-1 AR=90 AR=90','G3 X0 K1 AR=90','G1 X0 AR=45','G3 I-1 AR=45 TURN=1','G3 X1 AR=180']) {
    const run = interpretSinumerik('G0 X1\n' + line);
    assert.match(run.issue, /第 2 行/, line); assert.deepEqual(run.points, []);
  }
});
