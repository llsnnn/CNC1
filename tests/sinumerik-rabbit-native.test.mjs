// 日期：2026-11-21。执行者：Codex。验证原始 GBK 玉兔程序诊断及测试专用循环/刀补轮廓。
import assert from 'node:assert/strict';
import test from 'node:test';
import { interpretSinumerik } from '../sinumerik.js';
import { loadRabbitNativeFixture } from './fixtures/sinumerik-rabbit-native.test-only.mjs';

const fixture = await loadRabbitNativeFixture();
const options = {
  start: [0, 0, 50],
  stockHeight: 190,
  machineOrigin: [0, 0, 0],
  rotaryAxes: ['A', 'C'],
  rotaryLimits: { A: { min: -110, max: 110 }, C: { min: -360, max: 360 } },
  tools: fixture.toolTable,
  workOffsets: { 54: [0, 0, 0] },
};

test('原始 GBK 玉兔程序保持哈希且无机床原点时返回 SUPA 源行诊断', () => {
  assert.equal(fixture.sourceHash, fixture.expectedSourceHash);
  assert.equal(fixture.sourceLineCount, 608779);
  assert.match(fixture.source, /N60 DEF REAL _camtolerance/);

  const result = interpretSinumerik(fixture.source, {
    start: options.start,
    stockHeight: options.stockHeight,
    tools: options.tools,
    rotaryAxes: options.rotaryAxes,
    rotaryLimits: options.rotaryLimits,
    workOffsets: options.workOffsets,
  });

  assert.equal(result.points.length, 0);
  assert.equal(result.errorLine, 30);
  assert.match(result.issue, /^第 31 行：SUPA 需要机床坐标原点/);
  assert.equal(fixture.sourceHash, fixture.expectedSourceHash, '解释过程不得修改原始 GBK 文件');
});

test('测试专用设置前缀执行 CYCLE82，并解释原始 N31030–N32320 CUT3DC 轮廓', () => {
  assert.ok(fixture.contour[0].startsWith('N31020 CUT3DC'));
  assert.ok(fixture.contour.some(line => line.startsWith('N31030 G41 G1')));
  assert.ok(fixture.contour.at(-1).startsWith('N32320 '));
  assert.match(fixture.source, /N31030 G41 G1 X53\.34916 Y\.3 F800\./);
  assert.match(fixture.source, /N32320 X53\.82819 Y-1\.22939/);

  const result = interpretSinumerik(fixture.program, options);
  assert.equal(result.issue, null, result.issue);
  assert.ok(result.points.length > fixture.contour.length);

  const cyclePoints = result.points.filter(point => point.line === fixture.cycleLineIndex && point.workSegment);
  assert.deepEqual(cyclePoints.map(point => point.tipInPart[2]), [2, -1.3, -1.3, 2]);
  assert.equal(cyclePoints.filter(point => point.dwell).length, 1);
  assert.ok(Math.abs(cyclePoints[1].duration - (60 / 200 * 3.3)) < 1e-12);
  assert.equal(cyclePoints[1].noCut, false);

  const contourPoints = result.points.filter(point => point.line >= fixture.contourStartLineIndex
    && point.line <= fixture.contourEndLineIndex);
  const cut = contourPoints;
  const compensated = cut.filter(point => point.modal.cutter === 41 && point.programmed
    && point.p.some((value, axis) => Math.abs(value - point.programmed[axis]) > 1e-9));
  const programLines = fixture.program.split(/\r?\n/);
  const contourSourceNumbers = cut.map(point => Number(/^N(\d+)/.exec(programLines[point.line])?.[1]));
  assert.ok(contourPoints.length >= fixture.contour.length - 3, `原始轮廓点不足：${contourPoints.length}`);
  assert.ok(cut.some(point => point.noCut === false), '刀补轮廓应作为实际切削段解释');
  assert.ok(compensated.length > 100, `CUT3DC 应应用 D6 半径补偿，实际补偿段 ${compensated.length}`);
  assert.ok(contourSourceNumbers.some(number => number >= 31090 && number <= 32250), '应保留完整圆周轮廓段');
  assert.ok(cut.some(point => point.tool === 9 && point.toolRadius === 3), '应使用测试工作区 D6 刀具几何');
  assert.equal(result.modal.tool, 9);
  assert.equal(result.modal.cutter, 40, '原始 N32310 G40 应退出刀补');
  assert.equal(fixture.sourceHash, fixture.expectedSourceHash, '测试 fixture 不得重写原始文件');
});
