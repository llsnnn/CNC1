// 2026-12-07，Codex。使用生产解释器冻结全量 MPF 控制时钟及源行映射。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';
import { IMPELLER_STOCK_ASSET, IMPELLER_STOCK_DIMENSIONS } from '../../impeller-stock.js';
import { getMachineKinematics, getMachineModel } from '../../machine-models.js';
import { interpretSinumerik } from '../../sinumerik.js';

const repo = new URL('../../', import.meta.url);
assert.equal(process.cwd().toLowerCase(), fileURLToPath(repo).replace(/[\\/]$/, '').toLowerCase());
const mpfPath = 'demo/DMU75_IMPELLER_FULL_SIM.MPF';
const workspacePath = 'demo/DMU75_IMPELLER_FULL_SIM.bo-cnc.json';
const sourcePath = 'demo/impeller-toolpaths.json';
const assetPaths = [mpfPath, workspacePath, sourcePath, IMPELLER_STOCK_ASSET];
const assets = await Promise.all(assetPaths.map(path => readFile(new URL(path, repo))));
const input = Object.fromEntries(assetPaths.map((path, index) => [path, {
  bytes: assets[index].byteLength, sha256: createHash('sha256').update(assets[index]).digest('hex'),
}]));
const program = assets[0].toString('utf8');
const workspace = JSON.parse(assets[1].toString('utf8'));
assert.equal(workspace.program.text, program);
assert.equal(workspace.system, 'five-axis');
assert.deepEqual(workspace.settings.stock, IMPELLER_STOCK_DIMENSIONS);

const model = getMachineModel(workspace.machineModels['five-axis']);
const kinematics = getMachineKinematics(model.id);
const stockHeight = workspace.settings.stock[2];
const options = {
  start: [0, 0, 50], modal: { a: 0, c: 0, tool: workspace.settings.tool },
  machineKinematics: kinematics, machineModelId: model.id, tools: workspace.controller.tools,
  workOffsets: workspace.controller.workOffsets, blockSkip: false, toolTableSize: kinematics.toolTableSize,
  rotaryAxes: model.definition.axes.filter(axis => axis.type === 'rotary').map(axis => axis.name),
  rotaryLimits: kinematics.rotaryLimits, stockHeight,
  machineOrigin: workspace.controller.machineOrigin ?? kinematics.defaultMachineOrigin(stockHeight),
};
const start = performance.now();
const result = interpretSinumerik(program, options);
const parseWallMs = performance.now() - start;
assert.equal(result.issue, null);
assert.equal(result.points[0].anchor, true);
assert.equal(result.points.length, result.blocks.length + 1);
assert.equal(result.modal.spindle, 0);
assert.equal(result.modal.coolant, false);
assert.ok(result.blocks.at(-1).events.some(event => event.type === 'end'));

let currentStep = '';
const sourceLines = program.split(/\r?\n/);
const stepAtLine = sourceLines.map(line => {
  currentStep = /^; WS \d+ (id\d+)\b/.exec(line)?.[1] ?? currentStep;
  return currentStep;
});
const totals = {};
const worksteps = {};
const toolChanges = [];
let tSim = 0;
const digest = createHash('sha256');
const ledgerName = 'nominal-segments.csv.gz';
const runDir = new URL(`./raw/h0-nc-${new Date().toISOString().replace(/[:.]/g, '-')}/`, import.meta.url);
await mkdir(runDir, { recursive: true });

function* ledger() {
  yield 'point,sourceLine1Based,blockId,ap238Step,tool,category,spindle,cutEligible,tStartS,tEndS,durationS,motionS,toolChangeFrom,toolChangeTo\n';
  for (let index = 1; index < result.points.length; index++) {
    const point = result.points[index];
    const block = result.blocks[index - 1];
    assert.equal(point.block, block.id);
    assert.equal(point.line, block.line);
    assert.ok(point.machine.every(Number.isFinite), `轨迹 ${index} 机床坐标无效`);
    assert.ok(Number.isFinite(point.duration) && point.duration > 0, `轨迹 ${index} 时间无效`);
    const motion = point.dwell ? 0 : point.motionSeconds ?? point.duration;
    assert.ok(Number.isFinite(motion) && motion >= 0 && motion <= point.duration);
    const category = point.synchronizedSpindle ? 'spindleSync' : point.dwell ? 'dwell'
      : point.rapid ? 'rapid' : 'feed';
    const cutEligible = !point.noCut && !point.rapid && point.spindle !== 0 && motion > 0;
    const end = tSim + point.duration;
    const step = stepAtLine[point.line];
    if (step) {
      const count = worksteps[step] ??= { points: 0, nominalSeconds: 0, cutEligiblePoints: 0, cutEligibleSeconds: 0 };
      count.points++;
      count.nominalSeconds += point.duration;
      if (cutEligible) {
        count.cutEligiblePoints++;
        count.cutEligibleSeconds += motion;
      }
    }
    const total = totals[category] ??= { points: 0, nominalSeconds: 0, motionSeconds: 0, cutEligiblePoints: 0 };
    total.points++;
    total.nominalSeconds += point.duration;
    total.motionSeconds += motion;
    total.cutEligiblePoints += Number(cutEligible);
    const { fromTool = '', toTool = '' } = point.toolChange ?? {};
    if (fromTool !== '') toolChanges.push({ line: point.line + 1, fromTool, toTool, tSimS: tSim });
    const row = `${index},${point.line + 1},${block.id},${step},${point.tool},${category},${point.spindle},` +
      `${Number(cutEligible)},${tSim},${end},${point.duration},${motion},${fromTool},${toTool}\n`;
    digest.update(row);
    yield row;
    tSim = end;
  }
}

const ledgerStarted = performance.now();
await pipeline(Readable.from(ledger()), createGzip(), createWriteStream(new URL(ledgerName, runDir), { flags: 'wx' }));
const ledgerWallMs = performance.now() - ledgerStarted;
assert.ok(Math.abs(tSim - result.totalSeconds) < 1e-8);
assert.ok(worksteps.id113080.cutEligiblePoints > 576);
assert.ok(toolChanges.length > 0);
const report = {
  schemaVersion: 1, node: process.version, input, modelId: model.id, controllerProfile: result.controllerProfile,
  initialState: { positionMm: options.start, modal: options.modal, machineOriginMm: options.machineOrigin, blockSkip: false },
  stock: workspace.settings, workOffsetsMm: options.workOffsets, tools: options.tools, rotaryLimits: options.rotaryLimits,
  clock: '解释器每段 duration 原值，NC 进给/快进/主轴倍率均为 100%。不含回参考点、换刀机构动画、暂停、碰撞、材料去除、网络、显示或最终排空。',
  parseWallMs, ledgerWallMs, nominalSeconds: tSim, parserTotalSeconds: result.totalSeconds,
  pointsIncludingAnchor: result.points.length, blocks: result.blocks.length, lastLine: result.blocks.at(-1).line + 1,
  lastPositionMm: result.points.at(-1).p, lastRotary: result.points.at(-1).rotary,
  diagnostics: result.diagnostics, totals, worksteps, toolChanges, ledger: ledgerName, ledgerDataSha256: digest.digest('hex'),
};
await writeFile(new URL('report.json', runDir), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
console.log(JSON.stringify({ raw: fileURLToPath(runDir), parseWallMs, ledgerWallMs, nominalSeconds: tSim,
  points: result.points.length, blocks: result.blocks.length, t7Id113080: worksteps.id113080, toolChanges: toolChanges.length }));
