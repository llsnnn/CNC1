// 日期：2026-11-17；执行者：Codex。
// NX 总装中 A 沿场景 X、C 沿场景 Y。控制器显示角采用右手约定，行程仍待机床参数核对。
import { Quaternion, Vector3 } from 'three';
import { interpolateVector, transformRotaryChain } from './kinematics.js';

export const DMG75_KINEMATICS = Object.freeze({
  modelId: 'dmg75-sinumerik-5x',
  controllerProfile: 'sinumerik-840dsl',
  units: 'mm',
  ratedLinearTravelMm: Object.freeze({ X: 750, Y: 650, Z: 560 }),
  // 选在台盘中心上方。包含显示刀柄后，SUPA Z0 D0 的主轴接口距台面约 625 mm。
  supaOriginAtTableMm: Object.freeze([0, 0, 466]),
  // 控制器逻辑刀表与 CAD 中能否辨认出物理刀库分开设置。
  toolTableSize: 32,
  rotaryAxes: Object.freeze({
    A: Object.freeze({ axis: 'A', sceneAxis: 'x', direction: 1, min: -110, max: 110, verified: false, evidence: 'NX 总装 2955895_DUMMY 与 2737664 夹紧环同轴支承面' }),
    C: Object.freeze({ axis: 'C', sceneAxis: 'y', direction: 1, min: -360, max: 360, verified: false, evidence: 'NX 总装 2927927 台盘同轴圆柱面；显示范围尚待机床参数核对' }),
  }),
  rotaryPivotsAtTableOrigin: Object.freeze({ C: Object.freeze([0, 0, 0]), A: Object.freeze([-15, 70, 70]) }),
});

export function defaultDmg75SupaOrigin(stockHeight) {
  const [x, y, z] = DMG75_KINEMATICS.supaOriginAtTableMm;
  return [x, y, z - stockHeight];
}

const finite = value => Number.isFinite(Number(value));

export function validateDmg75Axes(rotary = {}) {
  const result = { A: Number(rotary.A ?? 0), B: Number(rotary.B ?? 0), C: Number(rotary.C ?? 0) };
  const diagnostics = [];
  for (const [axis, definition] of Object.entries(DMG75_KINEMATICS.rotaryAxes)) {
    if (!finite(result[axis])) diagnostics.push(`${axis} 轴角度不是有限数`);
    if (result[axis] < definition.min || result[axis] > definition.max) diagnostics.push(`${axis} 轴超出显示配置范围 ${definition.min}…${definition.max}°`);
  }
  return { ok: diagnostics.length === 0, axes: result, diagnostics };
}

export function toolAxisFromDmg75(rotary = {}) {
  const { axes } = validateDmg75Axes(rotary);
  const a = axes.A * Math.PI / 180, c = axes.C * Math.PI / 180;
  const ca = Math.cos(a), sa = Math.sin(a), cc = Math.cos(c), sc = Math.sin(c);
  // 与 CAD 显示约定一致：R = Rx(A)·Ry(C)，将世界 +Y 刀轴反变换到工件坐标。
  return [sa * sc, ca, -sa * cc];
}

function dmg75RotaryChain(stockHeight) {
  if (!Number.isFinite(stockHeight) || stockHeight < 0 || stockHeight > 500) throw new Error('毛坯高度必须在 0–500 mm');
  const pivot = name => DMG75_KINEMATICS.rotaryPivotsAtTableOrigin[name].map((value, axis) => axis === 2 ? value - stockHeight : value);
  return [
    { name: 'C', direction: [0, 0, 1], pivot: pivot('C') },
    { name: 'A', direction: [1, 0, 0], pivot: pivot('A') },
  ];
}

export function machineTipFromPartTip(point, rotary = {}, stockHeight = 30) {
  const checked = validateDmg75Axes({ ...rotary, C: Number(rotary.C ?? 0) % 360 });
  if (!checked.ok) throw new Error(checked.diagnostics.join('；'));
  return transformRotaryChain(point, dmg75RotaryChain(stockHeight), checked.axes);
}

export function partTipFromMachineTip(point, rotary = {}, stockHeight = 30) {
  const checked = validateDmg75Axes({ ...rotary, C: Number(rotary.C ?? 0) % 360 });
  if (!checked.ok) throw new Error(checked.diagnostics.join('；'));
  return transformRotaryChain(point, dmg75RotaryChain(stockHeight), checked.axes, true);
}

export function toolDirectionInPart(rotary = {}) {
  const checked = validateDmg75Axes({ ...rotary, C: Number(rotary.C ?? 0) % 360 });
  if (!checked.ok) throw new Error(checked.diagnostics.join('；'));
  const a = checked.axes.A * Math.PI / 180, c = checked.axes.C * Math.PI / 180;
  return [Math.sin(a) * Math.sin(c), Math.sin(a) * Math.cos(c), Math.cos(a)];
}

export function rotaryForToolDirection(direction, current = {}, solution = 'positive', limits = DMG75_KINEMATICS.rotaryAxes) {
  if (!Array.isArray(direction) || direction.length !== 3 || !direction.every(Number.isFinite)) throw new Error('刀轴向量必须是有限三维向量');
  const length = Math.hypot(...direction);
  if (length < 1e-9) throw new Error('A3/B3/C3 刀轴向量长度不能为零');
  const [x, y, z] = direction.map(value => value / length);
  const tilt = Math.atan2(Math.hypot(x, y), z) * 180 / Math.PI;
  const azimuth = Math.atan2(x, y) * 180 / Math.PI;
  const withinLimits = (axis, degrees) => {
    const machine = DMG75_KINEMATICS.rotaryAxes[axis], limit = limits?.[axis] || machine;
    return degrees >= Math.max(machine.min, limit.min) && degrees <= Math.min(machine.max, limit.max);
  };
  const currentC = Number(current.C) || 0;
  if (tilt < 1e-8 && withinLimits('A', 0) && withinLimits('C', currentC)) return { A: 0, B: 0, C: currentC };
  const branches = [];
  for (const [branch, [a, c]] of [[0, [tilt, azimuth]], [1, [-tilt, azimuth + 180]]]) {
    const candidates = [];
    for (let cTurn = -2; cTurn <= 1; cTurn++) {
      const candidate = { A: a, B: 0, C: c + cTurn * 360 };
      if (!withinLimits('A', candidate.A) || !withinLimits('C', candidate.C)) continue;
      const da = candidate.A - (Number(current.A) || 0), dc = candidate.C - currentC;
      candidate.distance = da * da + dc * dc;
      candidates.push(candidate);
    }
    candidates.sort((left, right) => left.distance - right.distance);
    if (candidates.length) branches.push({ branch, candidate: candidates[0] });
  }
  branches.sort((left, right) => left.candidate.distance - right.candidate.distance);
  const selectedBranch = branches.find(item => item.branch === (solution === 'negative' ? 1 : 0));
  const selected = selectedBranch?.candidate;
  if (!selected) throw new Error('刀轴方向没有落在 DMU 75 A/C 显示配置范围内');
  const result = { A: selected.A, B: 0, C: selected.C };
  const solved = toolDirectionInPart(result);
  if (Math.hypot(...solved.map((value, index) => value - [x, y, z][index])) > 1e-7) {
    throw new Error('DMU 75 A/C 轴无法表示该刀轴方向');
  }
  return result;
}

export function dmg75MotionFraction(point, timeFraction) {
  const { duration, motionSeconds } = point;
  return motionSeconds > 0 && duration > motionSeconds
    ? Math.min(1, timeFraction * duration / motionSeconds) : timeFraction;
}

export function interpolateDmg75Pose(first, second, fraction) {
  const a = first.rotary || {}, b = second.rotary || a;
  const blend = axis => (a[axis] || 0) + ((b[axis] || 0) - (a[axis] || 0)) * fraction;
  let rotary = { A: blend('A'), B: blend('B'), C: blend('C') };
  const segment = second.workSegment;
  if (segment && first !== second) {
    const partTip = interpolateVector(segment.start, segment.end, fraction);
    // 在非奇异区间沿单位球最短圆弧插补，保持与块端相同的回转轴分支。
    if (segment.vectorInterpolation && fraction > 0 && fraction < 1 && Math.abs(a.A) > 1e-7 && Math.abs(b.A) > 1e-7) {
      const from = new Vector3(...toolDirectionInPart(a));
      const to = new Vector3(...toolDirectionInPart(b));
      const rotation = new Quaternion().setFromUnitVectors(from, to);
      const axis = from.applyQuaternion(new Quaternion().slerp(rotation, fraction));
      rotary = rotaryForToolDirection(axis.toArray(), rotary, a.A < 0 ? 'negative' : 'positive');
    }
    return { point: fraction === 0 ? [...first.p] : fraction === 1 ? [...second.p]
      : machineTipFromPartTip(partTip, rotary, segment.stockHeight), rotary, partTip };
  }
  return { point: interpolateVector(first.p, second.p, fraction), rotary, partTip: first === second ? second.tipInPart || null : null };
}

export function forwardDmg75({ xyz = [0, 0, 0], rotary = {} } = {}) {
  const checked = validateDmg75Axes(rotary);
  if (!checked.ok) return { ok: false, diagnostics: checked.diagnostics };
  return { ok: true, xyz: xyz.slice(0, 3), rotary: checked.axes, toolAxis: toolAxisFromDmg75(checked.axes),
    convention: 'A about scene X, C about scene Y; display convention pending verified DMU datum axes' };
}

// 供 840D 解释器注入的机床运动学适配器，控制器语义不再自行选择具体机型。
export const DMG75_SIMULATION_KINEMATICS = Object.freeze({
  modelId: DMG75_KINEMATICS.modelId,
  rotaryAxes: Object.freeze(Object.keys(DMG75_KINEMATICS.rotaryAxes)),
  rotaryLimits: DMG75_KINEMATICS.rotaryAxes,
  toolTableSize: DMG75_KINEMATICS.toolTableSize,
  defaultMachineOrigin: defaultDmg75SupaOrigin,
  motionFraction: dmg75MotionFraction,
  interpolatePose: interpolateDmg75Pose,
  machineTipFromPartTip,
  partTipFromMachineTip,
  rotaryForToolDirection,
  toolAxisFromRotary: toolAxisFromDmg75,
  toolDirectionInPart,
});
