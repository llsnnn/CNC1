// 日期：2026-11-12；执行者：Codex。验证新增 FANUC 0iM/0iT 循环与坐标功能。
import test from 'node:test';
import assert from 'node:assert/strict';
import { interpretProgram as run } from '../program.js';

const good = (code, system = 'mill', options = {}) => {
  const result = run(code, system, options);
  assert.equal(result.issue, null, result.issue || 'NC 解释失败');
  return result;
};
const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

test('G15/G16 极坐标在当前平面将半径/角度转换为笛卡尔轨迹', () => {
  const result = good('G16\nG0X10Y0\nG1X10Y90F100\nG15');
  near(result.points[0].p[0], 10); near(result.points[0].p[1], 0);
  near(result.points.at(-1).p[0], 0); near(result.points.at(-1).p[1], 10);
  assert.equal(result.modal.polar, false);
});

test('G51.1/G50.1 对指定轴执行镜像与取消', () => {
  const result = good('G51.1X0Y0\nG0X10Y20\nG50.1X0Y0\nG1X5Y5F100');
  assert.deepEqual(result.points.map(point => point.p), [[-10, -20, 0], [5, 5, 0]]);
  assert.deepEqual(result.modal.mirror, [false, false, false]);
});

for (const [cycle, extra = ''] of [[73, 'Q2'], [74, 'Q2'], [76, 'Q2'], [77, 'Q2'], [81, ''], [82, 'P100'], [83, 'Q2'], [84, ''], [85, ''], [86, ''], [87, ''], [88, 'P100'], [89, 'P100']]) {
  test(`0iM G${cycle} 固定循环生成有效钻孔/镗孔路径`, () => {
    const result = good(`G0X10Y10Z5\nG${cycle}X2Y2Z-5R1${extra}F100\nG80`);
    assert.ok(result.points.some(point => !point.rapid && point.p[2] === -5), `G${cycle} 没有到达孔底`);
    assert.equal(result.points.at(-1).p[2], 5);
    if ([74, 84].includes(cycle)) assert.ok(result.points.some(point => point.tapping));
    if ([76, 77, 87, 88].includes(cycle)) assert.ok(result.points.some(point => point.boring === cycle));
  });
}

test('G71 II 型凹槽轮廓允许主切削方向回退并沿轮廓分段粗车', () => {
  const result = good('G0X60Z2\nG71U2R.5\nG71P10Q40U.4W.2F.2\nN10G0X20\nN20G1Z-10\nN30X30\nN35Z-5\nN40X40Z-20\nM30', 'turn');
  const rough = result.points.filter(point => point.roughType === 2);
  assert.ok(rough.length > 10); assert.ok(new Set(rough.map(point => point.contourSegment)).size >= 4);
  assert.deepEqual(result.points.at(-1).p, [60, 0, 2]);
});

test('G72 II 型端面凹槽轮廓允许 X 方向回退', () => {
  const result = good('G0X60Z2\nG72W2R.5\nG72P10Q40U.4W.2F.2\nN10G0X20\nN20G1Z-10\nN30X30\nN35X15Z-5\nN40X40Z-20\nM30', 'turn');
  assert.ok(result.points.some(point => point.roughType === 2));
  assert.deepEqual(result.points.at(-1).p, [60, 0, 2]);
});

test('G76 使用刀尖角度斜向进刀、锥度和退尾倒角', () => {
  const result = good('G97S500M3\nG0X22Z2\nG76P020365Q100R.02\nG76X18Z-20P1000Q400R.2F2', 'turn');
  const cuts = result.points.filter(point => point.threading);
  assert.ok(cuts.length >= 4);
  assert.ok(cuts.some(point => point.threadInfeed === 'angled'));
  assert.ok(cuts.some(point => point.threadRetraction === 'chamfer'));
  assert.ok(cuts.every(point => point.threadAngle === 65));
  near(cuts.at(-1).p[0], 18); near(cuts.at(-1).p[2], -20);
  assert.deepEqual(result.points.at(-1).p, [22, 0, 2]);
});

test('G66 在 G28 参考点返回后触发一次宏', () => {
  const result = good('G66P200A1\nG28G0X0Y0Z0\nG67\nM30\nO200\n#100=#100+1\nM99');
  assert.equal(result.variables[100], 1);
  assert.ok(result.points.some(point => point.reference?.length === 3));
});

test('G66 在 G71 II 型复合车削完成后触发且宏内不递归', () => {
  const result = good('G66P200A1\nG0X60Z2\nG71U2R.5\nG71P10Q40U.4W.2F.2\nN10G0X20\nN20G1Z-10\nN30X30\nN35Z-5\nN40X40Z-20\nG67\nM30\nO200\n#100=#100+1\nM99', 'turn');
  assert.equal(result.variables[100], 2);
  assert.ok(result.points.some(point => point.roughType === 2));
  assert.deepEqual(result.points.at(-1).p, [60, 0, 2]);
});
