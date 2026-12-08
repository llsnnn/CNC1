// 日期：2026-11-19；执行者：Codex。以独立的 Three.js 轴心变换核验叶轮后置结果。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Vector3, Quaternion } from 'three';
import { MachineScene } from '../scene.js';
import { interpretSinumerik } from '../sinumerik.js';
import { IMPELLER_STOCK_ASSET, IMPELLER_STOCK_DIMENSIONS } from '../impeller-stock.js';
import { SparseVoxelStock } from '../sparse-voxel.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = name => fs.readFile(new URL(`../${name}`, import.meta.url), 'utf8');
const source = JSON.parse(await read('demo/impeller-toolpaths.json'));
const report = JSON.parse(await read('.codex/impeller-postprocess-report.json'));
const assembly = JSON.parse(await read('assets/machines/dmg75/assembly.json'));
const Z_SHIFT = 38.148899254016;
const HEIGHT = 92;
const configuration = [
  ['FULL', null, 124, 255520], ['ROUGH', 'roughing', 44, 69968],
  ['SEMI', 'semi-finishing', 28, 52040], ['FINISH', 'finishing', 52, 133512],
];

// 在场景坐标直接反转两个装配轴的旋转，不调用 Python 后置的正逆解函数。
const cadScene = point => {
  const delta = point.map((value, axis) => value - assembly.workAnchorCadMm[axis]);
  const dot = axis => delta.reduce((sum, value, index) => sum + value * assembly.axesCad[axis][index], 0);
  return new Vector3(dot('x'), dot('z'), -dot('y'));
};
const aPivot = cadScene(assembly.aPivotCadMm), cPivot = cadScene(assembly.cPivotCadMm);
const aAxis = new Vector3(1, 0, 0), cAxis = new Vector3(0, 1, 0);
const unrotate = (vector, pose, isPoint) => {
  const value = vector.clone();
  if (isPoint) value.sub(aPivot);
  value.applyAxisAngle(aAxis, -pose.A * Math.PI / 180);
  if (isPoint) value.add(aPivot).sub(cPivot);
  value.applyAxisAngle(cAxis, -pose.C * Math.PI / 180);
  if (isPoint) value.add(cPivot);
  return new Vector3(value.x, -value.z, value.y - (isPoint ? HEIGHT : 0));
};
const stockPoint = pose => unrotate(new Vector3(pose.X, pose.Z + HEIGHT, -pose.Y), pose, true);
const stockDirection = pose => unrotate(new Vector3(0, 1, 0), pose, false).normalize();
const fullPose = line => {
  if (!/^G[01] /.test(line)) return null;
  const entries = [...line.matchAll(/([XYZACF])([+-]?\d+(?:\.\d+)?)/g)].map(match => [match[1], Number(match[2])]);
  const pose = Object.fromEntries(entries);
  return 'XYZAC'.split('').every(axis => Number.isFinite(pose[axis])) ? pose : null;
};
const vectorError = (a, b) => a.distanceTo(new Vector3(...b));

test('叶轮源文件保持不变，检验工步与切削工步分离', async () => {
  const raw = await fs.readFile(new URL('../demo/impeller_alternate_1.238', import.meta.url));
  assert.equal(crypto.createHash('sha256').update(raw).digest('hex'), source.source.sha256);
  assert.equal(report.source.sha256, source.source.sha256);
  assert.equal(source.executionOrder.length, 918);
  assert.equal(source.steps.filter(step => !step.noCut).length, 124);
  assert.equal(source.steps.filter(step => step.noCut).length, 10);
  assert.equal(source.inspection.length, 784);
  assert.deepEqual(report.stock.sourceToStockTranslation, [0, 0, Z_SHIFT]);
  assert.equal(report.stock.shape, 'impeller-preform');
  assert.deepEqual(report.stock.boundsXYMm, IMPELLER_STOCK_DIMENSIONS.slice(0, 2));
  assert.equal(report.stock.asset, IMPELLER_STOCK_ASSET);
  assert.equal(report.stock.heightMm, HEIGHT);
  assert.notDeepEqual(aPivot.toArray(), cPivot.toArray());
});

test('以 AP238 原毛坯初始化体积，顶部保留凸台与通孔，外圈空气不会被显示为余料', async () => {
  const mesh = JSON.parse(await read(IMPELLER_STOCK_ASSET));
  assert.equal(mesh.source.sha256, source.source.sha256);
  assert.equal(mesh.source.solid, 'id25329');
  assert.equal(mesh.cadValid, true);
  assert.deepEqual(Object.keys(mesh.edgeUseHistogram), ['2']);
  assert.deepEqual(mesh.bounds[2], [-HEIGHT, 0]);
  assert.ok(Math.abs(mesh.source.blankDatumZMm - Z_SHIFT) < 1e-8);
  const [width, length, depth] = IMPELLER_STOCK_DIMENSIONS;
  for (const resolution of [1, .5]) {
    const stock = new SparseVoxelStock({width, length, depth, resolution, shape: 'impeller-preform', mesh});
    const initial = stock.materialVoxels;
    assert.ok(Math.abs(initial * resolution ** 3 / mesh.cadVolumeMm3 - 1) < .001);
    assert.equal(stock.isSolidAt([60, 0, -1]), false);
    assert.equal(stock.isSolidAt([0, 0, -1]), false);
    assert.equal(stock.isSolidAt([15, 0, -1]), true);
    assert.equal(stock.isSolidAt([60, 0, -75]), true);
    assert.equal(stock.isSolidAt([0, 0, -90]), false);
    const collar = [15, 0, -1];
    assert.equal(stock.removeToolAt(collar, [0, 0, 1], { radius: 1 }), true);
    assert.equal(stock.isSolidAt(collar), false);
    assert.equal(stock.isBaseSolidIndex(...stock.index(collar)), true);
    stock.reset();
    assert.equal(stock.materialVoxels, initial);
    assert.equal(stock.isSolidAt(collar), true);
  }
});

test('三轴高度场不会冒用平底刀包络处理圆角刀和锥球刀', () => {
  for (const shape of ['bull', 'taper-ball']) {
    const points = [{p:[0,0,-1]}, {p:[2,0,-1],rapid:false,spindle:1,toolShape:shape,toolRadius:4}];
    assert.equal(MachineScene.prototype.removeMillSegment.call({stockSweepOnly:false}, points, 1, 0, 1, 4, 8), false);
  }
});

test('五轴控制器随刀路记录完整刀具几何，换刀和修改刀表不会串用参数', () => {
  const tools = {
    7: { shape: 'bull', radius: 5, cornerRadius: 2, cuttingLength: 31, physicalLength: 1 },
    8: { shape: 'taper-ball', radius: 3.7958585, ballRadius: 4, taperAngle: 3, cuttingLength: 35, physicalLength: 2 },
  };
  const program = '%_N_PROFILE_MPF\nT7 M6\nS1000 M3\nG1 X10 Z-2 F100\nG1 X20\nM5\nT8 M6\nS1000 M3\nG1 X30 Z-2\nM30';
  const result = interpretSinumerik(program, { start: [0, 0, 50], tools });
  assert.equal(result.issue, null);
  const cuts = number => result.points.filter(point => !point.noCut && point.tool === number);
  const first = cuts(7)[0].toolGeometry, second = cuts(8)[0].toolGeometry;
  assert.equal(first, cuts(7)[1].toolGeometry);
  assert.notEqual(first, second);
  tools[7].cornerRadius = 1;
  assert.deepEqual([first.radius, first.cornerRadius, first.cuttingLength, first.physicalLength], [5, 2, 31, 1]);
  assert.deepEqual([second.ballRadius, second.taperAngle, second.cuttingLength, second.physicalLength], [4, 3, 35, 2]);
});

for (const [label, stage, stepCount, endpointCount] of configuration) {
  test(`${label} MPF 保留所有源端点、工步、方向并在显示限位内展开`, async () => {
    const file = `DMU75_IMPELLER_${label}_SIM.MPF`;
    const text = await read(`demo/${file}`), lines = text.trimEnd().split(/\r?\n/);
    const result = report.programs.find(program => program.file === file);
    const expected = source.steps.filter(step => !step.noCut && (!stage || step.stage === stage));
    assert.equal(expected.length, stepCount);
    assert.equal(result.steps.length, stepCount);
    assert.equal(result.sourceEndpoints, endpointCount);
    assert.equal(crypto.createHash('sha256').update(text).digest('hex'), result.sha256);
    assert.match(lines[0], /^%_N_DMU75_IMPELLER_\w+_SIM_MPF$/);
    assert.equal(lines.at(-1), 'M30');
    assert.equal(lines.filter(line => line.trim() === 'M30').length, 1);
    assert.doesNotMatch(text, /^\s*(?!;).*\b(?:TRAORI|CYCLE800|G49)\b/m);
    assert.deepEqual(result.steps.map(step => step.source), expected.map(step => step.id));
    let matched = 0, emitted = 0, sampled = 0, maxError = 0, maxDirectionError = 0;
    for (let index = 0; index < expected.length; index++) {
      const expectedStep = expected[index], stepReport = result.steps[index];
      const stepLines = lines.slice(stepReport.firstLine - 1, stepReport.lastLine);
      assert.equal(stepLines[1], 'M5 M9');
      assert.equal(stepLines[2], 'G0 Z300');
      assert.equal(stepLines[3], 'G0 A0 C0');
      assert.equal(stepLines.filter(line => line.startsWith('; PATH ')).length, expectedStep.paths.length);
      const poses = stepLines.map(fullPose).filter(Boolean);
      emitted += poses.length;
      for (const pose of poses) {
        assert.ok(Math.abs(pose.A) <= 110 + 1e-8, `${file} A=${pose.A}`);
        assert.ok(Math.abs(pose.C) <= 360 + 1e-8, `${file} C=${pose.C}`);
        if (pose.F !== undefined) assert.ok(pose.F > 0);
      }
      let cursor = 0;
      for (const path of expectedStep.paths) {
        for (let pointIndex = 0; pointIndex < path.positions.length; pointIndex++) {
          const expectedPoint = path.positions[pointIndex].map((value, axis) => value + (axis === 2 ? Z_SHIFT : 0));
          const expectedDirection = path.directions[pointIndex];
          while (cursor < poses.length) {
            const pose = poses[cursor++];
            if (vectorError(stockPoint(pose), expectedPoint) < 0.00001 && vectorError(stockDirection(pose), expectedDirection) < 0.0000001) {
              matched++;
              break;
            }
          }
          assert.ok(cursor <= poses.length && matched > 0, `${file} ${expectedStep.id} 未匹配源端点`);
          // 若扫描到末尾，独立再检查末点，避免游标越界恰巧被误判为通过。
          if (cursor === poses.length) {
            assert.ok(vectorError(stockPoint(poses.at(-1)), expectedPoint) < 0.00001);
            assert.ok(vectorError(stockDirection(poses.at(-1)), expectedDirection) < 0.0000001);
          }
        }
      }
      // 采用与后置四分点不同的采样位置，检查机床轴线性插补后的工件局部误差。
      for (let poseIndex = 1; poseIndex < poses.length; poseIndex += 173) {
        const left = poses[poseIndex - 1], right = poses[poseIndex];
        const p0 = stockPoint(left), p1 = stockPoint(right), d0 = stockDirection(left), d1 = stockDirection(right);
        const rotation = new Quaternion().setFromUnitVectors(d0, d1);
        for (const t of [0.37, 0.63]) {
          const middle = Object.fromEntries('XYZAC'.split('').map(axis => [axis, left[axis] + (right[axis] - left[axis]) * t]));
          const expectedPoint = p0.clone().lerp(p1, t);
          const expectedDirection = d0.clone().applyQuaternion(new Quaternion().slerp(rotation, t));
          maxError = Math.max(maxError, stockPoint(middle).distanceTo(expectedPoint));
          maxDirectionError = Math.max(maxDirectionError, stockDirection(middle).angleTo(expectedDirection) * 180 / Math.PI);
          sampled++;
        }
      }
    }
    assert.equal(matched, endpointCount);
    assert.equal(emitted, endpointCount + result.insertedInterpolationPoints);
    assert.ok(sampled > 100);
    assert.ok(maxError <= 0.0101, `${file} 独立采样位置误差 ${maxError}`);
    assert.ok(maxDirectionError <= 0.0201, `${file} 独立采样刀轴误差 ${maxDirectionError}`);
    const workspace = JSON.parse(await read(`demo/${file.replace('.MPF', '.bo-cnc.json')}`));
    assert.equal(workspace.program.text, text);
    assert.equal(workspace.system, 'five-axis');
    assert.equal(workspace.settings.sweepOnly, false);
    assert.equal(workspace.settings.voxelMode, 'sparse');
    assert.equal(workspace.settings.voxelResolutionMm, 1);
    assert.equal(workspace.settings.voxelChunkSize, 16);
    assert.equal(workspace.settings.voxelMaxUpdates, 40000);
    assert.equal(workspace.settings.stockShape, 'impeller-preform');
    assert.deepEqual(workspace.settings.stock, IMPELLER_STOCK_DIMENSIONS);
  });
}

// 每个程序在独立本地进程编译，避免四份二十万点轨迹同时保存在测试进程内。
const compileScript = `
  import fs from 'node:fs';
  import { interpretSinumerik } from './sinumerik.js';
  const file = process.argv[1];
  const workspace = JSON.parse(fs.readFileSync(file.replace(/\\.MPF$/, '.bo-cnc.json'), 'utf8'));
  const result = interpretSinumerik(workspace.program.text, {start:[0,0,50],tools:workspace.controller.tools,
    rotaryAxes:['A','C'],rotaryLimits:{A:{min:-110,max:110},C:{min:-360,max:360}}});
  const last = result.points.at(-1);
  process.stdout.write(JSON.stringify({issue:result.issue,points:result.points.length,last:last && {p:last.p,rotary:last.rotary},
    ended:result.blocks.some(block=>block.events.some(event=>event.type==='end')),
    finite:result.points.every(point=>point.machine.every(Number.isFinite)&&Number.isFinite(point.duration)),
    spindle:result.modal.spindle,coolant:result.modal.coolant,seconds:result.totalSeconds}));
`;

test('全量与三个阶段 MPF 均可由当前840D解释器编译并以M30结束', () => {
  for (const [label] of configuration) {
    const file = `demo/DMU75_IMPELLER_${label}_SIM.MPF`;
    const result = JSON.parse(execFileSync(process.execPath, ['--max-old-space-size=4096', '--input-type=module', '--eval', compileScript, file], { cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 120000 }));
    assert.equal(result.issue, null, `${file}: ${result.issue}`);
    assert.equal(result.ended, true);
    assert.equal(result.finite, true);
    assert.ok(result.points > 50000);
    assert.ok(result.seconds > 0 && Number.isFinite(result.seconds));
    assert.equal(result.spindle, 0);
    assert.equal(result.coolant, false);
    assert.equal(result.last.p[2], 300);
    assert.deepEqual(result.last.rotary, { A: 0, B: 0, C: 0 });
  }
});
