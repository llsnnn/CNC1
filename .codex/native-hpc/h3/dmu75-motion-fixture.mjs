// 2026-12-07 Codex：运行生产 DMU75 插补，保存合成姿态与真实 T7 分支清单。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DMG75_SIMULATION_KINEMATICS as kinematics } from '../../../dmg75-kinematics.js';
import { getMachineKinematics, getMachineModel } from '../../../machine-models.js';
import { interpretSinumerik } from '../../../sinumerik.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = name => readFileSync(new URL(`../../../${name}`, import.meta.url));
const rotary = (A, C) => ({ A, B: 0, C });

function sample(first, second, height, t) {
  const fraction = kinematics.motionFraction(second, t);
  const pose = kinematics.interpolatePose(first, second, fraction);
  return {
    t, fraction, rotary: pose.rotary, machineTip: pose.point,
    tip: pose.partTip ?? kinematics.partTipFromMachineTip(pose.point, pose.rotary, height),
    axis: kinematics.toolDirectionInPart(pose.rotary),
  };
}

function synthetic(m) {
  const first = { p: m.tip0, rotary: rotary(m.a0, m.c0) };
  const second = { p: m.tip1, rotary: rotary(m.a1, m.c1), duration: m.duration, motionSeconds: m.motionSeconds };
  if (m.mode !== 'machine_linear') {
    first.p = kinematics.machineTipFromPartTip(m.tip0, first.rotary, m.stockHeight);
    second.p = kinematics.machineTipFromPartTip(m.tip1, second.rotary, m.stockHeight);
    second.workSegment = { start: m.tip0, end: m.tip1, stockHeight: m.stockHeight,
      vectorInterpolation: m.mode === 'part_tool_vector' };
  }
  const fractions = Array.from({ length: 65 }, (_, i) => i / 64);
  const dwellAt = m.motionSeconds / m.duration;
  if (dwellAt > 0 && dwellAt < 1) fractions.push(dwellAt - 1e-8, dwellAt, dwellAt + 1e-8);
  return { id: m.id, poses: [...new Set(fractions)].sort((a, b) => a - b).map(t => sample(first, second, m.stockHeight, t)) };
}

function actualT7() {
  const file = 'demo/DMU75_IMPELLER_FULL_SIM.MPF';
  const workspaceFile = 'demo/DMU75_IMPELLER_FULL_SIM.bo-cnc.json';
  const sourceBytes = read(file), workspaceBytes = read(workspaceFile);
  const program = sourceBytes.toString('utf8');
  const workspace = JSON.parse(workspaceBytes.toString('utf8'));
  assert.equal(workspace.program.text, program);
  const model = getMachineModel(workspace.machineModels['five-axis']);
  const machine = getMachineKinematics(model.id);
  const stockHeight = workspace.settings.stock[2];
  const nc = interpretSinumerik(program, {
    start: [0, 0, 50], modal: { a: 0, c: 0, tool: workspace.settings.tool },
    machineKinematics: machine, machineModelId: model.id, tools: workspace.controller.tools,
    workOffsets: workspace.controller.workOffsets, toolTableSize: machine.toolTableSize,
    rotaryAxes: model.definition.axes.filter(axis => axis.type === 'rotary').map(axis => axis.name),
    rotaryLimits: machine.rotaryLimits, stockHeight,
    machineOrigin: workspace.controller.machineOrigin ?? machine.defaultMachineOrigin(stockHeight),
  });
  assert.equal(nc.issue, null);
  assert.ok(nc.blocks.at(-1).events.some(event => event.type === 'end'));
  const sourceStep = 'id113080';
  let activeStep;
  const inStep = program.split(/\r?\n/).map(line => {
    activeStep = /^; WS \d+ (id\d+)\b/.exec(line)?.[1] ?? activeStep;
    return activeStep === sourceStep;
  });
  const ledger = [], representatives = {};
  for (let i = 1; i < nc.points.length; i++) {
    const second = nc.points[i];
    if (!inStep[second.line]) continue;
    const first = nc.points[i - 1];
    const seg = second.workSegment;
    const a0 = first.rotary?.A ?? 0, a1 = second.rotary?.A ?? a0;
    const c0 = first.rotary?.C ?? 0, c1 = second.rotary?.C ?? c0;
    const vectorFlag = !!seg?.vectorInterpolation;
    const vectorBranch = vectorFlag && Math.abs(a0) > 1e-7 && Math.abs(a1) > 1e-7;
    const mode = !seg ? 'machine_linear' : vectorBranch ? 'part_tool_vector' : 'part_axis_linear';
    const eligible = !second.rapid && !second.noCut && second.spindle !== 0 && !second.dwell &&
      (second.motionSeconds ?? second.duration) > 0;
    ledger.push({ index: i, sourceLine: second.line + 1, mode, vectorFlag, eligible, duration: second.duration });
    const motionRank = 2 * Number(a0 !== a1 || c0 !== c1) + Number(first.p.some((value, axis) => value !== second.p[axis]));
    if (eligible && motionRank > (representatives[mode]?.motionRank ?? -1)) {
      const duration = second.duration;
      const motionSeconds = second.motionSeconds ?? duration;
      const height = seg?.stockHeight ?? stockHeight;
      const motion = { id: `T7_${mode}`, mode, tip0: seg?.start ?? first.p, tip1: seg?.end ?? second.p,
        a0, a1, c0, c1, duration, motionSeconds, stockHeight: height };
      representatives[mode] = { motion, motionRank, sourceLine: second.line + 1, vectorFlag, toolNumber: second.tool,
        tool: workspace.controller.tools[second.tool], poses: [0, .25, .5, .75, 1].map(t => sample(first, second, height, t)) };
    }
  }
  const eligible = ledger.filter(row => row.eligible);
  assert.equal(ledger.length, 3103);
  assert.equal(eligible.length, 3052);
  const physicalSeconds = ledger.reduce((sum, item) => sum + item.duration, 0);
  assert.ok(Math.abs(physicalSeconds - 161.46625752705842) < 1e-8);
  const branchCounts = Object.fromEntries(['machine_linear', 'part_axis_linear', 'part_tool_vector'].map(mode =>
    [mode, eligible.filter(item => item.mode === mode).length]));
  return { file, workspaceFile, sourceStep, sourceSha256: hash(sourceBytes), workspaceSha256: hash(workspaceBytes),
    ledgerSha256: hash(JSON.stringify(ledger)), compiledPoints: nc.points.length, physicalSeconds, ledger, branchCounts,
    eligiblePoints: eligible.length, vectorFlaggedEligible: eligible.filter(item => item.vectorFlag).length, representatives };
}

const requests = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify({ synthetic: requests.map(synthetic), t7: actualT7() }));
