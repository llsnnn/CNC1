import assert from 'node:assert/strict';
import test from 'node:test';
import { SINUMERIK_SEMANTIC_COVERAGE, getSinumerikSemanticCoverage, interpretSinumerik } from '../sinumerik.js';
import { operateChannelStatus, operateFunctionText } from '../operate-machine.js';

test('840D 语义覆盖矩阵从解释器入口可读且条目唯一', () => {
  const coverage = getSinumerikSemanticCoverage();
  assert.ok(coverage.length >= 10);
  assert.equal(new Set(coverage.map(item => item.id)).size, coverage.length);
  assert.ok(coverage.every(item => item.group && item.behavior && item.limits && item.syntax.length));
  assert.ok(coverage.some(item => item.id === 'program-spindle-positioning' && item.status === 'unsupported-diagnostic'));
  assert.ok(coverage.some(item => item.id === 'program-dwell' && item.status === 'supported-subset'));
  assert.ok(coverage.some(item => item.syntax.includes('CUT3DFF') && item.status === 'mode-selection-only'));
  assert.ok(Object.isFrozen(SINUMERIK_SEMANTIC_COVERAGE[0].syntax));
  assert.notEqual(coverage[0].syntax, getSinumerikSemanticCoverage()[0].syntax);
});

test('G4 支持手册规定的秒数/主轴转数形式，G4 段内地址不更改后续模态', () => {
  const timed = interpretSinumerik('G1 X1 F200 S300 M3\nG4 F3\nG4 S30\nG1 X2');
  assert.equal(timed.issue, null);
  assert.deepEqual(timed.points.slice(1, 3).map(point => point.duration), [3, 6]);
  assert.deepEqual(timed.points.slice(1, 3).map(point => !!point.synchronizedSpindle), [false, true]);
  assert.equal(timed.points.at(-1).feed, 200);
  assert.equal(timed.points.at(-1).rpm, 300);
  assert.equal(interpretSinumerik('G4 S30').issue.includes('G4 S'), true);
});

test('主轴定位、参考点返回及未实现循环不会被静默转换成空轨迹', () => {
  for (const [source, expected] of [['N10 SPOS=90', /主轴角度定位/], ['SPOSA=90', /主轴角度定位/],
    ['N20 M19', /未实现 M19/], ['G74 X0', /未实现 G74/], ['G81 X1', /未实现 G81/],
    ['G49', /未实现 G49/]]) {
    const result = interpretSinumerik(source);
    assert.match(result.issue, expected, source);
    assert.equal(result.points.length, 0, source);
  }
});

test('操作面板的倍率停留与真实 G4、空运行及主轴同步段一致', () => {
  const result = interpretSinumerik('G1 X1 F200 S300 M3\nG4 F3\nG4 S30\nG0 X2\nG1 X3');
  assert.equal(result.issue,null);
  const s = {points:result.points,progress:0,running:true,speed:0,rapidOverride:100,spindleOverride:100,spindleOn:true};
  const at = predicate => { const i=result.points.findIndex(predicate); assert.ok(i>=0); s.progress=(i-1)/(result.points.length-1); };
  at(p=>p.dwell && !p.synchronizedSpindle);
  assert.equal(operateChannelStatus(s).label,'循环运行','秒数停留不受进给倍率影响');
  at(p=>p.synchronizedSpindle);
  assert.equal(operateChannelStatus(s).label,'循环运行','转数停留由主轴驱动');
  s.spindleOn=false;
  assert.match(operateChannelStatus(s).reason,/等待主轴旋转/);
  s.spindleOn=true;
  at(p=>p.rapid);
  assert.equal(operateChannelStatus(s).label,'循环运行');
  s.rapidOverride=0;
  assert.match(operateChannelStatus(s).reason,/快移倍率/);
  at(p=>!p.rapid && !p.dwell && p.feed===200);
  assert.match(operateChannelStatus(s).reason,/进给倍率/);
  s.dryRun=true;
  assert.equal(operateChannelStatus(s).label,'循环运行','空运行采用独立速度');
  s.emergencyStop=true; s.alarm='EMG';
  assert.equal(operateChannelStatus(s).label,'急停');
});

test('操作面板保留 G641 的 ADIS 小数精度与当前辅助状态', () => {
  const result=interpretSinumerik('G641 ADIS=0.05\nG91 G1 X1 F200');
  assert.equal(result.issue,null);
  const s={modal:result.modal,spindleOn:true,spindleDirection:-1,coolantOn:true};
  const text=operateFunctionText(s);
  assert.match(text.g,/G91/);
  assert.match(text.g,/G641 ADIS 0\.05 mm/);
  assert.match(text.m,/M4 主轴反转.*M8 冷却开/);
});
