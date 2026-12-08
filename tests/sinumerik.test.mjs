// 日期：2026-11-17；执行者：Codex。验证 SINUMERIK 840D sl 五轴轨迹与换刀事件。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { interpretSinumerik, interpretSinumerikAsync } from '../sinumerik.js';
import { interpolateDmg75Pose, machineTipFromPartTip, partTipFromMachineTip, toolAxisFromDmg75, toolDirectionInPart } from '../dmg75-kinematics.js';

const tools = Object.fromEntries(Array.from({ length: 32 }, (_, index) => [index + 1, { radius: 5, physicalLength: 0 }]));

test('独立停留块保留原进给，刀具不进给也不去料', () => {
  const result = interpretSinumerik('G1 Z0 F200 M3\nG4 F1.5\nG1 Z-2');
  assert.equal(result.issue, null);
  assert.deepEqual(result.points[1].p, result.points[0].p);
  assert.equal(result.points[1].duration, 1.5);
  assert.equal(result.points[1].noCut, true);
  assert.equal(result.points[2].feed, 200);
  assert.match(interpretSinumerik('G4 F1 Z-1').issue, /停留请单独/);
});

test('G4 S 按主轴转数停留，且不覆盖先前的进给与转速', () => {
  const result = interpretSinumerik('G1 Z0 F200 S300 M3\nG4 S30\nG1 Z-2');
  assert.equal(result.issue, null);
  assert.equal(result.points[1].duration, 6);
  assert.equal(result.points[1].feed, 200);
  assert.equal(result.points[1].rpm, 300);
  assert.equal(result.points[2].feed, 200);
  assert.equal(result.points[2].rpm, 300);
  assert.equal(interpretSinumerik('G4 S30').issue.includes('先设定正转速'), true);
  assert.equal(interpretSinumerik('G4 F1 S30').issue.includes('停留请单独'), true);
  assert.equal(interpretSinumerik('S300 M=3\nG4 S30').points.at(-1).duration, 6);
});

test('显式连续 C 保留多圈插补，普通程序仍使用原限位', () => {
  const source = 'TRAORI M3\nG1 X10 Y0 Z-5 A25 C721 F200';
  const options = { start: [0, 0, 50], rotaryLimits: { C: { min: -360, max: 360 } }, tools: { 1: { cuttingEnabled: false } } };
  assert.match(interpretSinumerik(source, options).issue, /C 轴 721/);
  const result = interpretSinumerik(`;@BO-CNC CONTINUOUS-C\n${source}`, options);
  assert.equal(result.issue, null);
  const end = result.points.at(-1);
  assert.equal(end.rotary.C, 721);
  assert.equal(end.noCut, true);
  assert.deepEqual(end.p, machineTipFromPartTip([10, 0, -5], { A: 25, C: 1 }));
  assert.equal(interpolateDmg75Pose(result.points.at(-2), end, .5).rotary.C, 360.5);
  const withSpindle = { ...options, tools };
  assert.equal(interpretSinumerik(`;@BO-CNC CONTINUOUS-C\n${source}`, withSpindle).points.at(-1).noCut, false);
  assert.equal(interpretSinumerik(`;@BO-CNC CONTINUOUS-C\n${source} ;@BO-CNC NO-CUT`, withSpindle).points.at(-1).noCut, true);
});

test('SINUMERIK 六刀程序产生六个实际 M6 事件并回到 T1', async () => {
  const source = await fs.readFile(new URL('../TOOL-CHANGE-6.cnc', import.meta.url), 'utf8');
  const result = interpretSinumerik(source, { start: [0, 0, 50], tools });
  assert.equal(result.issue, null);
  assert.deepEqual(result.points.filter(point => point.toolChange).map(point => point.toolChange), [
    { fromTool: 1, toTool: 2 }, { fromTool: 2, toTool: 3 }, { fromTool: 3, toTool: 4 },
    { fromTool: 4, toTool: 5 }, { fromTool: 5, toTool: 6 }, { fromTool: 6, toTool: 1 },
  ]);
  assert.equal(result.modal.tool, 1);
});

test('G90/G91 与 A/C 联动保持姿态和刀轴向量', () => {
  const result = interpretSinumerik(`G21 G90 G0 X0 Y0 Z50 A0 C0
G1 X10 Y20 Z30 A15 C90 F100
G91 G1 X1 A5 C-10`, { tools });
  assert.equal(result.issue, null);
  assert.deepEqual(result.points.at(-1).p, [11, 20, 30]);
  assert.deepEqual(result.points.at(-1).rotary, { A: 20, B: 0, C: 80 });
  assert.deepEqual(result.points.at(-1).toolAxis, toolAxisFromDmg75({ A: 20, C: 80 }));
  assert.ok(Math.abs(Math.hypot(...result.points.at(-1).toolAxis) - 1) < 1e-12);
});

test('840D 的三十二项逻辑刀表与 CAD 刀位个数独立', () => {
  assert.equal(interpretSinumerik('T32 M6', { tools }).modal.tool, 32);
  const result = interpretSinumerik('T33 M6', { tools });
  assert.match(result.issue, /刀号范围/);
});

test('长刀 M6 保持主轴接口高度，后续增量 Z 从新刀尖位置开始', () => {
  const result = interpretSinumerik('T2 M6\nG91 G1 Z5 F200', {
    start: [0,0,50], tools: {1:{physicalLength:0}, 2:{physicalLength:35}}
  });
  assert.equal(result.issue, null);
  assert.deepEqual(result.points.map(point => point.p[2]), [50, 15, 20]);
});

test('原生 MPF 使用五轴联动并完成六次换刀，回到起点', async () => {
  const text = await fs.readFile(new URL('../DMU75_DEMO.MPF', import.meta.url), 'utf8');
  const result = interpretSinumerik(text, { start: [0,0,50], tools });
  assert.equal(result.issue, null);
  assert.deepEqual(result.points.filter(p => p.toolChange).map(p => p.toolChange.toTool), [2,3,4,5,6,1]);
  assert.deepEqual(result.points.find(p => p.rotary.C === 60).p, [15,-5,60]);
  assert.deepEqual(result.points.at(-1).p, [0,0,50]);
  assert.deepEqual(result.points.at(-1).rotary, { A:0, B:0, C:0 });
});

test('MPF 单位、工件偏置和段末 M30 符合当前解释子集', () => {
  const result = interpretSinumerik('G700 G55 G1 X1 F2\nG710 G91 X1\nM30\nX300', { workOffsets:{55:[5,0,0]} });
  assert.equal(result.issue, null);
  assert.deepEqual(result.points.at(-1).p, [31.4,0,50]);
  assert.equal(result.points[0].feed, 50.8);
  assert.equal(interpretSinumerik('N10 G71 X2 F3').points[0].p[0], 2);
  assert.match(interpretSinumerik('N10 G71\nN20 G2 X5').issue, /第 2 行.*圆心/);
});

test('MDA 继承旋转轴和预选刀，显式整圈角度保留持续时间', () => {
  const select = interpretSinumerik('T=5');
  const change = interpretSinumerik('M6\nG91 C=360', { start:[0,0,50], modal: { ...select.modal, c:-10 } });
  assert.equal(change.issue, null);
  assert.equal(change.points[1].toolChange.toTool, 5);
  assert.equal(change.points.at(-1).rotary.C, 350);
  assert.equal(change.points.at(-1).duration, 12);
});

test('A 轴超出 DMG75 显示配置范围时返回源行诊断', () => {
  const result = interpretSinumerik('G0 A111', { tools, rotaryLimits: { A: { min: -110, max: 110 } } });
  assert.match(result.issue, /A 轴 111° 超出显示配置范围/);
});

test('未配置的 B 轴不能被悄悄解析成五轴联动', () => {
  const result = interpretSinumerik('G0 B30', { tools, rotaryAxes: ['A', 'C'] });
  assert.match(result.issue, /B 轴未配置/);
});

test('相互冲突的同段运动和模态 G 代码拒绝生成歧义刀轨', () => {
  for (const source of ['G0 G1 X10', 'G90 G91 X10', 'G20 G21 X10',
    'G54 G55 X10', 'G40 G41 X10', 'G60 G64 X10', 'G601 G602 X10']) {
    const result = interpretSinumerik(source);
    assert.match(result.issue, /互相冲突/, source);
    assert.equal(result.points.length, 0, source);
  }
});

test('枢轴正逆变换随毛坯高度闭环', () => {
  for (const stockHeight of [30, 92]) for (const rotary of [{ A: 0, C: 0 }, { A: 40, C: 75 }, { A: -25, C: 210 }]) {
    const partTip = [15, -7, 11], machineTip = machineTipFromPartTip(partTip, rotary, stockHeight);
    const roundTrip = partTipFromMachineTip(machineTip, rotary, stockHeight);
    roundTrip.forEach((value, index) => assert.ok(Math.abs(value - partTip[index]) < 1e-10));
  }
});

test('TRAORI 与 ORIVECT 将 R50 原始方向向量换算为 DMU75 刀尖轨迹', async () => {
  const source = await fs.readFile(new URL('../demo/DMU75_R50_FIN.MPF', import.meta.url), 'utf8');
  const converted = await fs.readFile(new URL('../demo/DMU75_R50_FIN_SIM.MPF', import.meta.url), 'utf8');
  const options = { start: [0, 0, 50], stockHeight: 30, tools: { ...tools, 1: { shape: 'ball', radius: 3 }, 2: { shape: 'ball', radius: 3 } },
    rotaryAxes: ['A', 'C'], rotaryLimits: { A: { min: -110, max: 110 }, C: { min: -360, max: 360 } } };
  const tcp = interpretSinumerik(source, options), reference = interpretSinumerik(converted, options);
  assert.equal(tcp.issue, null);
  assert.equal(reference.issue, null);
  const tcpPoints = tcp.points.filter(point => point.tipInPart && point.spindle === 1 && !point.rapid);
  const referencePoints = reference.points.filter(point => point.spindle === 1 && !point.rapid);
  assert.equal(tcpPoints.length, 1764);
  assert.equal(referencePoints.length, tcpPoints.length);
  let machineError = 0, rotaryError = 0;
  for (let index = 0; index < tcpPoints.length; index++) {
    const actual = tcpPoints[index], expected = referencePoints[index];
    machineError = Math.max(machineError, ...actual.p.map((value, axis) => Math.abs(value - expected.p[axis])));
    rotaryError = Math.max(rotaryError, Math.abs(actual.rotary.A - expected.rotary.A), Math.abs(actual.rotary.C - expected.rotary.C));
  }
  assert.ok(machineError < 1e-5, `机床直线轴误差 ${machineError} mm`);
  assert.ok(rotaryError < 1e-5, `回转轴误差 ${rotaryError}°`);
  assert.equal(tcp.modal.tcp, false);
});

test('TCP 插补在工件刀尖坐标中采样而非线性连接机床端点', () => {
  const result = interpretSinumerik(`TRAORI\nG1 X15 Y0 Z10 A0 C0 F100\nG1 X15 Y0 Z10 A40 C75`, {
    start: [0, 0, 50], stockHeight: 92, tools, rotaryAxes: ['A', 'C'],
    rotaryLimits: { A: { min: -110, max: 110 }, C: { min: -360, max: 360 } },
  });
  assert.equal(result.issue, null);
  const first = result.points.at(-2), last = result.points.at(-1);
  const middle = interpolateDmg75Pose(first, last, .5);
  assert.deepEqual(middle.partTip, [15, 0, 10]);
  middle.point.forEach((value, axis) => assert.ok(Math.abs(value - [11.9003001044, 1.8576012984, -12.7481160996][axis]) < 1e-8));
  assert.notDeepEqual(middle.point, first.p.map((value, axis) => (value + last.p[axis]) / 2));
});

test('CYCLE800 倾斜框架定位 A/C、变换刀尖并支持框架取消', () => {
  const result = interpretSinumerik(`CYCLE800(0,"",0,57,0,0,0,0,30,0,0,0,0,1,0,0)\nG1 X10 Y0 Z5 F100\nCYCLE800()\nG91 G1 X1`, {
    start: [0, 0, 50], stockHeight: 30, tools, rotaryAxes: ['A', 'C'], workOffsets: {54: [5, -2, 3]},
    rotaryLimits: { A: { min: -110, max: 110 }, C: { min: -360, max: 360 } },
  });
  assert.equal(result.issue, null);
  const index = result.points[1], move = result.points[2], cancel = result.points[3];
  assert.ok(Math.abs(index.rotary.A - 30) < 1e-10);
  assert.equal(index.rotary.C, 90);
  assert.deepEqual(index.p, [0, 0, 50]);
  assert.deepEqual(interpolateDmg75Pose(result.points[0], index, .5).point, index.p);
  assert.equal(index.noCut, true);
  move.tipInPart.forEach((value, axis) => assert.ok(Math.abs(value - [16.1602540378, -2, 2.3301270189][axis]) < 1e-8));
  assert.deepEqual(cancel.p, move.p);
  assert.deepEqual(result.points[4].p, [move.p[0] + 1, move.p[1], move.p[2]]);
  assert.equal(result.modal.cycleFrame.active, false);
});

test('空间角与叠加框架可只计算坐标，保持转台原位', () => {
  const result = interpretSinumerik(`CYCLE800(0,"",0,64,0,0,0,90,30,0,0,0,0,0)
CYCLE800(0,"",1,57,2,0,0,0,0,0,0,0,0,0)
G0 X0 Y0 Z0`, { start: [0, 0, 50] });
  assert.equal(result.issue, null);
  assert.deepEqual(result.points.at(-1).rotary, { A: 0, B: 0, C: 0 });
  const tip = result.points.at(-1).p;
  assert.ok(Math.hypot(tip[0], tip[1] - Math.sqrt(3), tip[2] + 1) < 1e-10);
});

test('既有直线轴程序保留原进给计时', () => {
  const result = interpretSinumerik('G1 X50 F60000', { start: [0, 0, 50] });
  assert.equal(result.issue, null);
  assert.equal(result.totalSeconds, .05);
});

test('方向插补和工作零点切换继承实际刀位', () => {
  const result = interpretSinumerik('TRAORI(1)\nORIVECT\nG1 B3=1 C3=1\nG55\nG91 G1 X2 A3=1 C3=1\nG1 C3=2', {
    start: [2, 3, 50], workOffsets: {54: [0, 0, 0], 55: [10, 20, 30]},
  });
  assert.equal(result.issue, null);
  const [first, zeroShift, second, vertical] = result.points.slice(-4);
  assert.deepEqual(first.p, zeroShift.p);
  const middle = interpolateDmg75Pose(zeroShift, second, .5);
  const component = 1 / Math.sqrt(6);
  const expected = [component, component, 2 * component];
  assert.ok(Math.hypot(...toolDirectionInPart(middle.rotary).map((v, i) => v - expected[i])) < 1e-10);
  assert.ok(Math.hypot(...middle.partTip.map((v, i) => v - [3, 3, 50][i])) < 1e-10);
  assert.deepEqual(vertical.rotary, { A: 0, B: 0, C: 90 });
});

test('不支持的刀具变换组选项和退刀参数不会被忽略', () => {
  const options = { tools, rotaryAxes: ['A', 'C'], rotaryLimits: { A: { min: -110, max: 110 }, C: { min: -360, max: 360 } } };
  assert.match(interpretSinumerik('TRAORI(2)', options).issue, /参数组 1/);
  assert.match(interpretSinumerik('CYCLE800(1,"",0,57)', options).issue, /退刀路径未配置/);
  assert.match(interpretSinumerik('CYCLE800(0,"TABLE",0,57)', options).issue, /轴组 .*未配置/);
  assert.match(interpretSinumerik('CYCLE800(0,"",0,57', options).issue, /括号没有闭合/);
  assert.match(interpretSinumerik('TRAORI\nCYCLE800()', options).issue, /先用 TRAFOOF/);
  assert.match(interpretSinumerik('TRAORI\nORIVECT\nG1 A3=0 B3=0 C3=0', options).issue, /向量长度不能为零/);
  assert.equal(interpretSinumerik('/CYCLE800(\n(TRAORI K)\nG0 Z20', { ...options, blockSkip: true }).issue, null);
});

test('标准 XYZAC 行沿用当前起点、进给与零点设置，并执行轴限制校验', () => {
  const path = 'G1 X1.0 Y-2.0 Z3.0 A2.0 C-2.0 F4.0\n/G0 X2.0 Y2.0 Z2.0 A2.0 C2.0';
  const preview = interpretSinumerik(path, { start: [0, 0, 50], tools });
  assert.deepEqual(preview.points[1].p, [1, -2, 3]);
  assert.equal(preview.points[1].feed, 4);

  const options = {
    start: [10, 20, 30], modal: { absolute: false, feedUnits: 20, a: 30, c: 25, spindle: 1, tool: 3 },
    tools: { 3: { radius: 6 } }, blockSkip: true,
  };
  const incremental = interpretSinumerik(path, options);
  const move = incremental.points[1];
  assert.equal(incremental.points.length, 2);
  assert.deepEqual(move.p, [11, 18, 33]);
  assert.deepEqual(move.rotary, { A: 32, B: 0, C: 23 });
  assert.equal(move.feed, 101.6);
  assert.equal(move.toolRadius, 6);
  assert.equal(move.noCut, false);

  const absolute = interpretSinumerik(path, { workOffsets: { 54: [4, 5, 6] } });
  assert.deepEqual(absolute.points[0].p, [5, 3, 9]);
  const limited = interpretSinumerik(path, { ...options, rotaryLimits: { A: { min: -31, max: 31 } } });
  assert.match(limited.issue, /第 1 行.*A 轴 32° 超出显示配置范围/);
});

test('分批解释产生相同的轨迹、加工时间和跨批次诊断', async () => {
  const source = `G90 G54\nT2 M6\nS1000 M3\n${'G1 X1.0 Y-2.0 Z3.0 A2.0 C-2.0 F4.0\n'.repeat(600)}`;
  const options = { start: [0, 0, 50], tools, workOffsets: { 54: [1, 2, 3] } };
  for (const program of [`${source}M30`, `${source}C999`]) {
    const withLimits = { ...options, rotaryLimits: { C: { min: -360, max: 360 } } };
    assert.deepEqual(await interpretSinumerikAsync(program, withLimits), interpretSinumerik(program, withLimits));
  }
});

test('分批解释可取消，连续注释和空行也会让出事件循环', async () => {
  const controller = new AbortController();
  const reason = new DOMException('测试取消', 'AbortError');
  const options = { start: [0, 0, 50], signal: controller.signal };
  const source = `${'; 注释\n\n'.repeat(300)}G1 X1 F100\nM30`;
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(interpretSinumerikAsync(source, options), error => error === reason);
    await assert.rejects(interpretSinumerikAsync('M30', options), error => error === reason);
  } finally {
    clearTimeout(timer);
  }
});
