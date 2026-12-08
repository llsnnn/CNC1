// 日期：2026-11-09；执行者：Codex。用真实程序验证几何预览边界。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { linearPreview, turningProgram, escapeHtml } from '../program.js';

test('原EX10的所有绝对坐标与提取记录一致', () => {
  const text = readFileSync(new URL('../assets/programs/EX10.cnc', import.meta.url), 'utf8');
  const stored = JSON.parse(readFileSync(new URL('../assets/programs/mill-path.json', import.meta.url), 'utf8'));
  const actual = linearPreview(text);
  assert.equal(actual.issue, null);
  assert.equal(actual.points.length, 5803);
  assert.deepEqual(actual.points.map(({p,line,rapid}) => ({p,line,rapid})), stored.points);
});

test('省略轴沿用上一绝对位置，小数、紧凑词和注释可读取', () => {
  const { points, issue } = linearPreview('G21G90\nG00X10.Y-2.Z50.\nG01X.5F100 (Y999)\nZ-1;X100\nM30');
  assert.equal(issue, null);
  assert.deepEqual(points.map(x => x.p), [[10, -2, 50], [.5, -2, 50], [.5, -2, -1]]);
  assert.equal(points[0].rapid, true);
  assert.equal(points[1].rapid, false);
});

test('程序结束后的坐标不进入轨迹', () => {
  assert.equal(linearPreview('G90G0X1\nM30\nX999').points.length, 1);
});

for (const [name, code] of [
  ['缺失子程序', 'M98P123\nX1'], ['增量U轴', 'U1'], ['旋转轴', 'G0A90X1'],
  ['未闭合注释', 'G0X1 (comment'], ['缺失行号', 'IF[#1EQ0]GOTO20'],
]) test(`遇到${name}返回源行诊断`, () => {
  const result = linearPreview(`G90G0X0\n${code}`);
  assert.equal(result.points.length, 0);
  assert.ok(result.issue);
});

test('只有M指令的程序仍可执行状态事件', () => {
  const result = linearPreview('%\nM3S100\nM30','mill',{events:true,start:[0,0,50]});
  assert.equal(result.issue,null); assert.equal(result.modal.spindle,0); assert.ok(result.blocks.length === 2);
});
test('斜线程序段保留跳段标记供操作面板切换', () => {
  const result = linearPreview('G0X0Y0Z10\n/G1X20Y0Z0F100\nG1X30Y0Z5F100');
  assert.equal(result.issue, null);
  assert.deepEqual(result.points.map(point => Boolean(point.skip)), [false, true, false]);
  assert.equal(result.points.filter(point => !point.skip).length, 2);
});
test('车削演示使用XZ绝对坐标', () => {
  const preview = linearPreview(turningProgram, 'turn');
  assert.equal(preview.issue, null);
  assert.equal(preview.points.length, 11);
  assert.ok(preview.points.every(x => x.p[1] === 0));
});
test('铣削去料演示包含毛坯内部的多层进给轨迹', () => {
  const text = readFileSync(new URL('../assets/programs/MILLING-REMOVAL.cnc', import.meta.url), 'utf8');
  const preview = linearPreview(text);
  assert.equal(preview.issue, null);
  assert.ok(preview.points.some(point => !point.rapid && point.p[2] <= -2));
  assert.ok(preview.points.some(point => !point.rapid && point.p[2] <= -5));
});
test('0iT的G90/G94执行返回起点的车削循环', () => {
  assert.deepEqual(linearPreview('G90X50Z-20', 'turn').points.at(-1).p,[0,0,0]);
  assert.deepEqual(linearPreview('G94X50Z-20', 'turn').points.at(-1).p,[0,0,0]);
  assert.ok(linearPreview('G0X50Y10Z20', 'turn').issue);
});
test('HTML转义保留程序原始文字', () => assert.equal(escapeHtml('<>&"\''), '&lt;&gt;&amp;&quot;&#39;'));
test('八份原始资产的SHA256与来源账本一致', () => {
  const manifest = JSON.parse(readFileSync(new URL('../assets/sources.json', import.meta.url), 'utf8'));
  assert.equal(manifest.files.length, 8);
  for (const record of manifest.files) {
    const content = readFileSync(new URL(`../assets/${record.asset}`, import.meta.url));
    assert.equal(createHash('sha256').update(content).digest('hex'), record.sha256);
  }
});
