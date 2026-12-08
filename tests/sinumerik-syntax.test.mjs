// 日期：2026-11-21；执行者：Codex。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createNumericScope, expandNumericAddresses, numericValue, splitNcArguments, takeStatement } from '../sinumerik-syntax.js';

test('840D 实数变量声明和同块赋值', () => {
  const scope = createNumericScope();
  assert.equal(takeStatement('N60 DEF REAL _camtolerance', scope), true);
  assert.equal(takeStatement('N70 DEF REAL _X_HOME, _Y_HOME, _Z_HOME, _A_HOME, _C_HOME', scope), true);
  assert.equal(takeStatement('_camtolerance=0.06 _X_HOME=0.0 _Y_HOME=1+2', scope), true);
  assert.deepEqual({ ...scope }, { _CAMTOLERANCE: 0.06, _X_HOME: 0, _Y_HOME: 3, _Z_HOME: 0, _A_HOME: 0, _C_HOME: 0 });
});

test('地址表达式转换不修改刀具名称或 MSG 字符串', () => {
  const scope = createNumericScope({ _X_HOME: 0, _Y_HOME: 2, _Z_HOME: 3, _A_HOME: 0, _C_HOME: 0 });
  assert.equal(expandNumericAddresses('SUPA G0 X=_X_HOME Y=_Y_HOME Z=_Z_HOME A=_A_HOME C=_C_HOME D14', scope), 'SUPA G0 X0 Y2 Z3 A0 C0 D14');
  assert.equal(expandNumericAddresses('MSG("X=_X_HOME")', scope), 'MSG("X=_X_HOME")');
});

test('数值表达式和循环参数支持空参数、方括号与引号', () => {
  const scope = createNumericScope({ TOL: 0.06, X: 2 });
  assert.equal(numericValue('[TOL*2]+X', scope), 2.12);
  assert.deepEqual(splitNcArguments('2.,0.,[TOL*2],"A,B",,1.'), ['2.', '0.', '[TOL*2]', '"A,B"', '', '1.']);
  assert.throws(() => numericValue('BAD+1', scope), /无法计算表达式/);
});

test('注释剥离保留 MSG/CYCLE 调用，并检查括号配对', () => {
  assert.equal(takeStatement('N10 (comment) DEF REAL VALUE (tail)', createNumericScope()), true);
  assert.throws(() => takeStatement('N10 (unterminated', createNumericScope()), /注释右括号/);
  assert.equal(expandNumericAddresses('MSG("X=_X_HOME") (comment) CYCLE82(2.,0.,2.,-1.)', { _X_HOME: 4 }), 'MSG("X=_X_HOME")  CYCLE82(2.,0.,2.,-1.)');
});

test('INT/BOOL 声明按类型保存，赋值采用同一类型', () => {
  const scope = createNumericScope();
  assert.equal(takeStatement('DEF INT COUNT', scope), true);
  assert.equal(takeStatement('DEF BOOL ENABLE', scope), true);
  assert.equal(takeStatement('COUNT=3.9 ENABLE=0', scope), true);
  assert.equal(scope.COUNT, 3);
  assert.equal(scope.ENABLE, 0);
});

test('未实现的 SPOS/SPOSA 与系统变量写入返回诊断，不进入局部变量表', () => {
  for (const source of ['SPOS=90', 'SPOSA=90', 'DEF REAL SPOS', '$P_TOOLNO=1']) {
    assert.throws(() => takeStatement(source, createNumericScope()), /SPOS|SPOSA|系统变量/);
  }
  const scope = createNumericScope();
  assert.equal(takeStatement('DEF REAL VALUE', scope), true);
  assert.throws(() => takeStatement('VALUE=2 SPOS=90', scope), /SPOS/);
  assert.equal(scope.VALUE, 0);
  assert.equal(takeStatement('VALUE=2 R1=VALUE+1', scope), true);
  assert.equal(scope.R1, 3);
});

test('坐标地址不被当作变量声明或普通变量赋值', () => {
  const scope = createNumericScope({ X: 9 });
  assert.equal(takeStatement('X=1', scope), false);
  assert.equal(expandNumericAddresses('G0 X=_X_HOME A3=[1+2]', { _X_HOME: 2 }), 'G0 X2 A3=3');
});

test('NX2212 源程序中的全部 DEF 和变量赋值均可被词法层消费', () => {
  const file = fs.readdirSync(new URL('../demo/', import.meta.url)).find(name => /^NX2212.*-NC\.mpf$/i.test(name));
  const source = new TextDecoder('gbk').decode(fs.readFileSync(new URL(`../demo/${file}`, import.meta.url)));
  const scope = createNumericScope();
  let count = 0;
  for (const line of source.split(/\r?\n/)) {
    if (!/^N\d+\s*(?:DEF\s+|_[A-Za-z][A-Za-z0-9_]*\s*=)/i.test(line.trim())) continue;
    assert.equal(takeStatement(line, scope), true, line);
    count++;
  }
  assert.equal(count, 168);
  assert.equal(scope._CAMTOLERANCE, 0.06);
  assert.deepEqual({ ...scope }, {
    _CAMTOLERANCE: 0.06, _X_HOME: 0, _Y_HOME: 0, _Z_HOME: 0, _A_HOME: 0, _C_HOME: 0,
    _F_CUTTING: 0, _F_ENGAGE: 0, _F_RETRACT: 0,
  });
});
