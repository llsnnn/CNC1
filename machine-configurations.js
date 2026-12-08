// 日期：2026-11-23；执行者：Codex。集中保存机床轴、运动组及刀具/工件挂接配置。
import { DMG75_KINEMATICS } from './dmg75-kinematics.js';

function axisDefinition(name, type, options = {}) {
  const unit = type === 'linear' ? 'mm' : 'deg';
  const displayRange = options.displayRange
    ? Object.freeze({ min: options.displayRange.min, max: options.displayRange.max, unit })
    : null;
  const machineLimits = options.machineLimits
    ? Object.freeze({ min: options.machineLimits.min, max: options.machineLimits.max, unit })
    : null;
  return Object.freeze({
    name,
    type,
    unit,
    coordinateMode: options.coordinateMode || 'position',
    strokeLength: options.strokeLength ?? null,
    machineLimits,
    displayRange,
    verificationStatus: options.verificationStatus || 'unconfigured',
    source: options.source || null,
    motionGroup: options.motionGroup || null,
    sceneComponent: options.sceneComponent || null,
    sceneDirection: options.sceneDirection || null,
    directionDatum: options.directionDatum || null,
    positionDatum: options.positionDatum || null,
  });
}

function motionGroup(id, parent, axes = [], options = {}) {
  return Object.freeze({
    id,
    parent,
    axes: Object.freeze(axes),
    sceneName: options.sceneName || id,
    mountDatum: options.mountDatum || null,
  });
}

function motionChain(groups, toolCarrier, workCarrier) {
  return Object.freeze({ groups: Object.freeze(groups), toolCarrier, workCarrier });
}

function machineDefinition(axes, motion, referenceFrame = null, kinematicsAdapterId = null) {
  return Object.freeze({
    schemaVersion: 1,
    geometryUnits: 'mm',
    kinematicsAdapterId,
    motion,
    axes: Object.freeze(axes),
    referenceFrame: referenceFrame ? Object.freeze({
      simulationReferenceMm: referenceFrame.simulationReferenceMm
        ? Object.freeze([...referenceFrame.simulationReferenceMm]) : null,
      originMeaning: referenceFrame.originMeaning || null,
      verificationStatus: referenceFrame.verificationStatus || 'unconfigured',
      source: referenceFrame.source || null,
    }) : null,
  });
}

const xyzAxes = () => [axisDefinition('X', 'linear'), axisDefinition('Y', 'linear'), axisDefinition('Z', 'linear')];
const millChain = motionChain([
  motionGroup('table', null, ['X', 'Y']),
  motionGroup('spindle', null, ['Z']),
], 'spindle', 'table');

const dmg75LinearAxes = [
  axisDefinition('X', 'linear', {
    strokeLength: DMG75_KINEMATICS.ratedLinearTravelMm.X,
    verificationStatus: 'user-provided', source: '用户提供的行程长度',
    motionGroup: 'xSlide', sceneComponent: 'x', sceneDirection: 1, positionDatum: 'spindleInterface',
  }),
  axisDefinition('Y', 'linear', {
    strokeLength: DMG75_KINEMATICS.ratedLinearTravelMm.Y,
    verificationStatus: 'user-provided', source: '用户提供的行程长度',
    motionGroup: 'ySlide', sceneComponent: 'z', sceneDirection: -1, positionDatum: 'spindleInterface',
  }),
  axisDefinition('Z', 'linear', {
    strokeLength: DMG75_KINEMATICS.ratedLinearTravelMm.Z,
    verificationStatus: 'user-provided', source: '用户提供的行程长度',
    motionGroup: 'zSlide', sceneComponent: 'y', sceneDirection: 1, positionDatum: 'spindleInterface',
  }),
];

const dmg75RotaryAxes = Object.entries(DMG75_KINEMATICS.rotaryAxes).map(([name, axis]) => {
  const group = name === 'A' ? 'aBody' : 'cPlate';
  const pivotDatum = name === 'A' ? 'aPivot' : 'cPivot';
  return axisDefinition(name, 'rotary', {
    displayRange: axis,
    verificationStatus: 'display-only',
    source: 'DMU 75 仿真显示配置，角度范围待机床参数核实',
    motionGroup: group,
    directionDatum: name === 'A' ? 'aAxisCad' : 'cAxisCad',
    positionDatum: pivotDatum,
  });
});

export const MACHINE_DEFINITIONS = Object.freeze({
  'mill-original': machineDefinition(xyzAxes(), millChain),
  'turn-original': machineDefinition([
    axisDefinition('X', 'linear', { coordinateMode: 'diameter' }),
    axisDefinition('Z', 'linear'),
  ], motionChain([
    motionGroup('turret', null, ['X', 'Z']),
    motionGroup('chuck', null),
  ], 'turret', 'chuck')),
  'haas-mill': machineDefinition(xyzAxes(), millChain),
  'dmg75-sinumerik-5x': machineDefinition([
    ...dmg75LinearAxes,
    ...dmg75RotaryAxes,
  ], motionChain([
    motionGroup('ySlide', null, ['Y'], { sceneName: 'Y-slide', mountDatum: 'origin' }),
    motionGroup('xSlide', 'ySlide', ['X'], { sceneName: 'X-slide', mountDatum: 'origin' }),
    motionGroup('zSlide', 'xSlide', ['Z'], { sceneName: 'Z-ram', mountDatum: 'origin' }),
    motionGroup('spindle', 'zSlide', [], { sceneName: '3595117-001-ASM', mountDatum: 'spindleInterface' }),
    motionGroup('rotor', 'spindle', [], { sceneName: 'spindle-nose', mountDatum: 'spindleInterface' }),
    motionGroup('aBody', null, ['A'], { sceneName: '2955895-DUMMY', mountDatum: 'aPivot' }),
    motionGroup('cPlate', 'aBody', ['C'], { sceneName: '2927927', mountDatum: 'cPivot' }),
    motionGroup('table', 'cPlate', [], { sceneName: 'work-fixture', mountDatum: 'origin' }),
  ], 'spindle', 'table'), {
    simulationReferenceMm: DMG75_KINEMATICS.supaOriginAtTableMm,
    originMeaning: '台面中心基准下的仿真参考原点',
    verificationStatus: 'simulation-reference',
    source: 'DMU 75 仿真机床配置',
  }, 'dmg75-five-axis-v1'),
});

// 用户登记的是各轴的 MCS 上下界，额定行程长度不足以推导这些端点。
export function normalizeMachineAxisLimits(modelId, limits = {}) {
  const machine = Object.hasOwn(MACHINE_DEFINITIONS, modelId) && MACHINE_DEFINITIONS[modelId];
  if (!machine) throw new Error(`轴限位的机床型号无效：${modelId}`);
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new Error('机床轴限位必须按轴登记');
  const result = {};
  for (const [name, entry] of Object.entries(limits)) {
    const axis = machine.axes.find(item => item.name === name);
    if (!axis) throw new Error(`当前机床未配置 ${name} 轴`);
    if (!entry || !Number.isFinite(entry.min) || !Number.isFinite(entry.max) || entry.min >= entry.max) {
      throw new Error(`${name} 轴限位需要有限的数值，且下限小于上限`);
    }
    if (entry.unit !== axis.unit) throw new Error(`${name} 轴限位单位应为 ${axis.unit}`);
    if (typeof entry.source !== 'string' || !entry.source.trim()) throw new Error(`请填写 ${name} 轴限位的参数来源`);
    result[name] = { min: entry.min, max: entry.max, unit: axis.unit, source: entry.source.trim() };
  }
  return result;
}

// 下一片带上上一片末点，才能校验横跨分片边界的一整段 TCP 运动。
export function* machineMotionSlices(points) {
  const size = 4096;
  for (let i = 0; i < points.length; i += size) {
    yield { points: points.slice(Math.max(0, i - 1), i + size), hasMore: i + size < points.length };
  }
}

// 这里复用回放的运动学姿态。两端在线性轴范围内时，TCP 插补的中途仍可能越界。
export function validateMachineAxisMotion(points, limits, { machineOrigin, interpolatePose, physicalShift = [0, 0, 0],
  initialRotary = {}, toolChangeLiftMm = 0 } = {}) {
  const axes = Object.entries(limits || {});
  if (!axes.length) return;
  const check = (linear, rotary, record, phase = '') => {
    for (const [name, bound] of axes) {
      const i = 'XYZ'.indexOf(name);
      const value = i >= 0 ? linear[i] : rotary[name] ?? 0;
      const location = Number.isInteger(record.line) ? `第 ${record.line + 1} 行` : '当前位置';
      if (!Number.isFinite(value)) throw new Error(`${location} ${name} 轴机床坐标无效`);
      if (value < bound.min - 1e-8 || value > bound.max + 1e-8) {
        throw new Error(`${location}${phase}：${name} 轴机床坐标 ${Number(value.toFixed(5))} ${bound.unit} 超出轴限位 [${bound.min}, ${bound.max}] ${bound.unit}（${bound.source}）`);
      }
    }
  };
  const mechanical = (p, record) => machineOrigin
    ? [p[0] - machineOrigin[0], p[1] - machineOrigin[1], p[2] + (record.toolLength ?? physicalShift[2]) - machineOrigin[2]]
    : record.machine || p.map((value, i) => value + physicalShift[i]);
  let previous;
  for (const record of points) {
    const rotary = record.rotary || initialRotary;
    if (record.workSegment && previous && interpolatePose) {
      const delta = Math.max(...['A', 'B', 'C'].map(name => Math.abs((rotary[name] || 0) - (previous.rotary?.[name] || 0))));
      if (delta > 1e-10) {
        const steps = Math.max(2, Math.ceil(delta));
        for (let step = 1; step < steps; step++) {
          const pose = interpolatePose(previous, record, step / steps);
          check(mechanical(pose.point, record), pose.rotary, record, ' TCP 插补途中');
        }
      }
    }
    const position = mechanical(record.p, record);
    check(position, rotary, record);
    if (record.toolChange && toolChangeLiftMm > 0) {
      const liftFrom = previous ? mechanical(previous.p, previous) : position;
      check([liftFrom[0], liftFrom[1], liftFrom[2] + toolChangeLiftMm], previous?.rotary || rotary, record, ' 换刀抬升');
    }
    previous = record;
  }
}
