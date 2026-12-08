// 日期：2026-11-21；执行者：Codex。验证原生指令与可执行轨迹保持一致。
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { interpretSinumerik, interpretSinumerikAsync } from '../sinumerik.js';
import { defaultDmg75SupaOrigin, dmg75MotionFraction } from '../dmg75-kinematics.js';

const tools = { 1: { radius: 1 }, 2: { name: '点钻(6);M30', radius: 3, physicalLength: 6,
  edges: { 14: { length: 6, physicalLength: 6, radius: 2.5 } } } };
const start = [0, 0, 20];
const close = (actual, expected) => assert.ok(Math.hypot(...actual.map((value, index) => value - expected[index])) < 1e-8,
  `${actual} 应接近 ${expected}`);

test('以中文登记名精确预选，再换刀和选择刀沿；消息和注释与刀名独立', () => {
  const profile = { tools, start };
  const result = interpretSinumerik(`N10 T="点钻(6);M30" ; 改变预选而不换刀
MSG("新刀待命; M30")
M6 D14
MSG()
G0 X5`, profile);
  assert.equal(result.issue, null);
  assert.equal(result.points.length, 5);
  assert.equal(result.points[1].tool, 1);
  assert.deepEqual(result.points[2].toolChange, { fromTool: 1, toTool: 2 });
  assert.equal(result.points[2].modal.d, 14);
  assert.equal(result.points[2].toolRadius, 2.5);
  assert.deepEqual(result.blocks.flatMap(b => b.events).filter(e => e.type === 'message').map(e => e.value), ['新刀待命; M30', '']);
  assert.match(interpretSinumerik('T="点钻" M6', profile).issue, /没有配置刀具名称/);
  assert.match(interpretSinumerik('T="点钻(6);M30" M6', { ...profile, tools: { ...tools, 3: tools[2] } }).issue, /名称.*重复/);
});

test('SUPA 单段绕过 G54 和可编程框架，D0 不消除实际刀具伸出长度', () => {
  const code = 'DEF REAL _HOME\n_HOME=5\nT2 M6 D14\nG54\nTRANS X2 Y3 Z4\nSUPA G0 X=_HOME Z0 D0\nG0 X0 Y0 Z0 D14';
  const options = { tools, start, workOffsets: { 54: [10, 11, 12] } };
  assert.match(interpretSinumerik(code, options).issue, /SUPA.*机床坐标原点/);
  const result = interpretSinumerik(code, { ...options, machineOrigin: [100, 110, 120] });
  assert.equal(result.issue, null);
  const [supa, work] = result.points.slice(-2);
  close(supa.p, [105, 0, 114]);
  assert.equal(supa.toolLength, 6);
  assert.equal(supa.noCut, true);
  close(work.p, [12, 14, 16]);
});

test('DMU 75 默认 SUPA 在更换毛坯与装刀后仍回到同一主轴位置', () => {
  for (const [stockHeight, physicalLength] of [[30, 30], [190, 90]]) {
    const result = interpretSinumerik('G54\nSUPA G0 Z0 D0\nSUPA G0 X0 Y0 A0 C0', {
      start: [10, 10, 20], stockHeight, machineOrigin: defaultDmg75SupaOrigin(stockHeight),
      workOffsets: { 54: [10, 11, 12] }, tools: { 1: { radius: 3, physicalLength } },
    });
    assert.equal(result.issue, null, result.issue);
    const park = result.points.at(-1);
    close([park.p[0], park.p[1], park.p[2] + stockHeight + park.toolLength], [0, 0, 466]);
  }
});

test('MCALL 钻两孔、在每孔底停留并取消，后续单段不再钻孔', () => {
  const result = interpretSinumerik(`DEF REAL _HOLE=-5
S1000 M3
F100
MCALL CYCLE82(4,0,2,_HOLE,,.5)
X-15 Y0
X15 Y0
MCALL
G0 X25 Y0`, { tools, start });
  assert.equal(result.issue, null);
  assert.deepEqual(result.points.filter(p => p.dwell).map(p => [p.p, p.duration]), [[[-15, 0, -5], .5], [[15, 0, -5], .5]]);
  assert.ok(result.points.filter(p => p.line === 4 || p.line === 5).filter(p => p.blockEnd).length === 2);
  close(result.points.at(-1).p, [25, 0, 4]);
});

test('刀补倒角、消息空段和 G40 退出沿用连续的实际刀尖坐标', () => {
  for (const [comp, sign] of [['G41', 1], ['G42', -1]]) {
    const result = interpretSinumerik(`TRAORI\nCUT3DC\n${comp} G1 X10 F300\nMSG("过角")\nG1 Y10\nG40\nG1 X20`, { tools, start });
    assert.equal(result.issue, null);
    const move = line => result.points.find(point => point.line === line);
    close(move(2).tipInPart, [10 - sign, sign, 20]);
    close(move(3).p, move(2).p);
    close(move(4).workSegment.start, move(2).tipInPart);
    close(move(4).p, [10 - sign, 10, 20]);
    close(move(5).p, move(4).p);
    close(move(6).workSegment.start, move(4).tipInPart);
    close(move(6).p, [20, 10, 20]);
  }
  assert.match(interpretSinumerik('CUT3DFF\nG41 G1 X10', { tools, start }).issue, /表面法向/);
  assert.match(interpretSinumerik('G41 G1 X10\nG1 X0', { tools, start }).issue, /刀补轮廓无法相交/);
});

test('精确停与高速轮廓使用不同的轨迹和到位计时', () => {
  const run = commands => interpretSinumerik(`S1000 M3\n${commands}\nG1 X10 F600\nG1 Y10`, { tools, start });
  const exact = run('G60 G601 FNORM');
  const blended = run('CYCLE832(.06,11,.3)');
  const deselected = run('CYCLE832(.06,0,1)');
  for (const r of [exact, blended, deselected]) assert.equal(r.issue, null);
  const corner = r => r.points.at(-2);
  close(corner(exact).p, [10, 0, 20]);
  assert.equal(corner(exact).motionSeconds, 1);
  assert.equal(corner(exact).duration, 1.03);
  assert.equal(dmg75MotionFraction(corner(exact), .99), 1);
  assert.ok(Math.abs(dmg75MotionFraction(corner(exact), .5) - .515) < 1e-10);
  assert.equal(corner(blended).modal.highSpeed.orientation, .3);
  const delta = Math.hypot(corner(blended).p[0] - 10, corner(blended).p[1]);
  assert.ok(delta > 0 && delta <= .06);
  close(blended.blocks.at(-1).start, corner(blended).p);
  close(deselected.points.at(-2).p, [10, 0, 20]);
  assert.equal(deselected.diagnostics[0].code, 'CYCLE832_DESELECTED');
  const singleStop = interpretSinumerik('S1000 M3\nCYCLE832(.06,1,1)\nG9 G601 G1 X10 F600\nG1 Y10', { tools, start });
  close(singleStop.points.at(-2).p, [10, 0, 20]);
  assert.equal(singleStop.points.at(-2).exactStop, true);
  assert.equal(singleStop.points.at(-1).exactStop, undefined);
});

test('G641 ADIS 按距离约束平滑进给拐角并检查未实现地址', () => {
  const result = interpretSinumerik('G710\nG641 ADIS=0.05\nG1 X10 F600\nG1 Y10', { start });
  assert.equal(result.issue, null);
  assert.equal(result.modal.pathRounding.tolerance, 0.05);
  const corner = result.points.find(point => point.line === 2);
  const deviation = Math.hypot(corner.p[0] - 10, corner.p[1]);
  assert.ok(deviation > 0 && deviation <= 0.05);
  assert.equal(result.diagnostics[0].code, 'G641_SIMULATION_SUBSET');
  assert.match(result.diagnostics[0].message, /不代表 840D NCK 动态轨迹/);

  const inch = interpretSinumerik('G20 G641 ADIS=0.01\nG1 X1 F2\nG1 Y1', { start });
  assert.equal(inch.issue, null);
  assert.equal(inch.modal.pathRounding.tolerance, 0.254);
  assert.match(interpretSinumerik('G1 X1\nADIS=0.05').issue, /ADIS/);
  assert.match(interpretSinumerik('G641 ADISPOS=0.05').issue, /ADISPOS.*快速路径平滑/);
  const zero = interpretSinumerik('G641\nG1 X1 F100');
  assert.equal(zero.issue, null);
  assert.equal(zero.modal.pathRounding.tolerance, 0);
});

test('G641 与 G60/G64/CYCLE832 切换时不跨模态连接拐角', () => {
  const switched = interpretSinumerik(`G641 ADIS=0.05
G1 X10 F600
G1 Y10
G60 G1 X20
G1 Y20
G64 G1 X30
G1 Y30`, { start });
  assert.equal(switched.issue, null, switched.issue);
  const line2 = switched.points.find(point => point.line === 1 && point.programPosition);
  const line3 = switched.points.find(point => point.line === 2 && point.programPosition);
  assert.ok(Math.hypot(line2.p[0] - 10, line2.p[1]) <= 0.05);
  close(line3.p, [10, 10, 20]);
  close(switched.points.find(point => point.line === 3 && point.programPosition).p, [20, 10, 20]);
  close(switched.points.find(point => point.line === 5 && point.programPosition).p, [30, 20, 20]);

  const cycle = interpretSinumerik(`G641 ADIS=0.05
G1 X10 F600
G1 Y10
CYCLE832(.1,1,1)
G1 X20
G1 Y20
CYCLE832(0,0)
G1 X30
G1 Y30`, { start });
  assert.equal(cycle.issue, null, cycle.issue);
  const g641Corner = cycle.points.find(point => point.line === 1 && point.programPosition);
  const highSpeedCorner = cycle.points.find(point => point.line === 4 && point.programPosition);
  assert.ok(Math.hypot(g641Corner.p[0] - 10, g641Corner.p[1]) <= 0.05);
  assert.ok(Math.hypot(highSpeedCorner.p[0] - 20, highSpeedCorner.p[1] - 10) <= 0.1);
  close(cycle.points.find(point => point.line === 7 && point.programPosition).p, [30, 20, 20]);
});

test('DMU75 mixed-surface MPF 完整解释 G641 ADIS 五轴轨迹', async () => {
  const source = await fs.readFile(new URL('../demo/DMU75_MIXED_SURFACE_SIM.MPF', import.meta.url), 'utf8');
  const result = await interpretSinumerikAsync(source, {
    start: [0, 0, 50], rotaryAxes: ['A', 'C'],
    tools: { 1: { radius: 6, physicalLength: 0 } },
  });
  assert.equal(result.issue, null, result.issue);
  assert.ok(result.points.length > 36000);
  assert.ok(result.blocks.length > 36000);
  assert.equal(result.modal.pathRounding.tolerance, 0.05);
  assert.equal(result.diagnostics.filter(item => item.code === 'G641_SIMULATION_SUBSET').length, 1);
  const blended = result.points.find(point => point.modal?.pathRounding?.mode === 'G641' && point.tipInPart && point.programPosition &&
    Math.hypot(...point.tipInPart.map((value, index) => value - point.programPosition[index])) > 1e-7);
  assert.ok(blended, 'G641 应处理该五轴 CAM 路径上的一个进给过渡');
});
