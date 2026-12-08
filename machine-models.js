// 日期：2026-11-23；执行者：Codex。机床配置保存轴参数来源和验证状态。
import { DMG75_SIMULATION_KINEMATICS } from './dmg75-kinematics.js';
import { MACHINE_DEFINITIONS } from './machine-configurations.js';

export const MACHINE_MODELS = Object.freeze([
  Object.freeze({
    id: 'mill-original', name: '原有三轴铣床', systems: Object.freeze(['mill']), adapter: 'original', resource: null,
    capabilities: Object.freeze({ realCAD: false, axes: true, legacy: true, collision: 'legacy-aabb-proxies', toolStockCollision: 'heightfield-sampled-sweep' }),
    definition: MACHINE_DEFINITIONS['mill-original'],
  }),
  Object.freeze({
    id: 'turn-original', name: '原有两轴车床', systems: Object.freeze(['turn']), adapter: 'original', resource: null,
    capabilities: Object.freeze({ realCAD: false, axes: true, legacy: true, collision: 'legacy-aabb-proxies', toolStockCollision: 'turn-profile-sampled-sweep' }),
    definition: MACHINE_DEFINITIONS['turn-original'],
  }),
  Object.freeze({
    id: 'haas-mill', name: 'Haas 精细铣床', systems: Object.freeze(['mill']), adapter: 'cad',
    resource: './assets/machines/haas/',
    // CAD 机构能力由经过校准的资源配置决定，不能由品牌或文件扩展名推断。
    capabilities: Object.freeze({ realCAD: true, axes: true, spindle: true, sourceRotor: false,
      manufacturerTravelVerified: false, calibration: 'geometry-reference', collision: 'display-aabb-proxies',
      toolStockCollision: 'heightfield-sampled-sweep', requiresCalibration: false }),
    definition: MACHINE_DEFINITIONS['haas-mill'],
    calibrationNotice: '基于源几何参考校准，机构显示跟随当前控制状态。源资料未提供独立主轴转子、丝杠及可核实的厂商行程；此显示校准不代表厂商机械精度。',
  }),
  Object.freeze({
    id: 'dmg75-sinumerik-5x', name: 'DMG MORI DMU 75 monoBLOCK（五轴）', systems: Object.freeze(['five-axis']), adapter: 'dmu-assembly',
    resource: './assets/machines/dmg75/',
    capabilities: Object.freeze({ realCAD: true, axes: true, rotaryAxes: ['A', 'C'], spindle: true,
      sourceRotor: true, manufacturerTravelVerified: false, calibration: 'NX-assembly',
      collision: 'display-aabb-proxies', toolStockCollision: 'sparse-voxel-swept', requiresCalibration: true }),
    definition: MACHINE_DEFINITIONS['dmg75-sinumerik-5x'],
    calibrationNotice: '基于 NX 总装定位主轴、舱门、A 轴支架和 C 轴台面。轴行程、回转正向与换刀站位仍需机床参数核对。',
  }),
]);

const VALID_AXIS_NAMES = new Set(['X', 'Y', 'Z', 'A', 'B', 'C']);
const VALID_AXIS_TYPES = new Set(['linear', 'rotary']);
const VALID_AXIS_VERIFICATION = new Set(['unconfigured', 'user-provided', 'display-only', 'verified']);
const VALID_REFERENCE_VERIFICATION = new Set(['unconfigured', 'simulation-reference', 'verified']);
const VALID_COLLISION_MODELS = new Set(['legacy-aabb-proxies', 'display-aabb-proxies']);
const VALID_TOOL_STOCK_COLLISION_MODELS = new Set([
  'not-implemented', 'heightfield-sampled-sweep', 'turn-profile-sampled-sweep', 'sparse-voxel-swept',
]);
const KINEMATICS_ADAPTERS = new Map([['dmg75-five-axis-v1', DMG75_SIMULATION_KINEMATICS]]);

export function validateMachineDefinition(model) {
  const errors = [];
  const definition = model?.definition;
  if (!model?.id) errors.push('缺少机床模型 ID');
  if (!Array.isArray(model?.systems) || model.systems.length === 0) errors.push('至少需要一个兼容系统');
  if (typeof model?.adapter !== 'string' || !model.adapter) errors.push('缺少机床适配器类型');
  if (!VALID_COLLISION_MODELS.has(model?.capabilities?.collision)) errors.push('缺少明确的碰撞能力状态');
  if (!VALID_TOOL_STOCK_COLLISION_MODELS.has(model?.capabilities?.toolStockCollision)) errors.push('缺少明确的刀具与毛坯碰撞能力状态');
  if (definition?.schemaVersion !== 1) errors.push('机床定义版本必须为 1');
  if (definition?.geometryUnits !== 'mm') errors.push('机床几何单位必须为 mm');
  if (definition?.kinematicsAdapterId !== null && definition?.kinematicsAdapterId !== undefined &&
      !KINEMATICS_ADAPTERS.has(definition.kinematicsAdapterId)) {
    errors.push(`机床运动学适配器未注册：${definition.kinematicsAdapterId}`);
  }
  const kinematics = KINEMATICS_ADAPTERS.get(definition?.kinematicsAdapterId);
  if (kinematics) {
    const configuredRotaryAxes = Array.isArray(definition.axes)
      ? definition.axes.filter(axis => axis?.type === 'rotary').map(axis => axis.name).sort() : [];
    const adapterRotaryAxes = Array.isArray(kinematics.rotaryAxes) ? [...kinematics.rotaryAxes].sort() : [];
    if (!adapterRotaryAxes.length || configuredRotaryAxes.join(',') !== adapterRotaryAxes.join(',')) {
      errors.push('机床回转轴定义与运动学适配器不一致');
    }
  }
  if (!Array.isArray(definition?.axes) || definition.axes.length === 0) {
    errors.push('机床定义至少需要一个轴');
    return { valid: false, errors };
  }

  const names = new Set();
  for (const axis of definition.axes) {
    if (!axis || typeof axis !== 'object') {
      errors.push('轴定义必须为对象');
      continue;
    }
    if (!VALID_AXIS_NAMES.has(axis.name)) errors.push(`轴名称无效：${axis.name}`);
    if (names.has(axis.name)) errors.push(`轴名称重复：${axis.name}`);
    names.add(axis.name);
    if (!VALID_AXIS_TYPES.has(axis.type)) errors.push(`${axis.name} 轴类型无效`);
    const expectedUnit = axis.type === 'linear' ? 'mm' : axis.type === 'rotary' ? 'deg' : null;
    if (axis.unit !== expectedUnit) errors.push(`${axis.name} 轴单位必须为 ${expectedUnit || '有效轴类型单位'}`);
    if (!['position', 'diameter'].includes(axis.coordinateMode)) errors.push(`${axis.name} 轴坐标模式无效`);
    if (axis.coordinateMode === 'diameter' && axis.type !== 'linear') errors.push(`${axis.name} 轴直径编程模式只适用于直线轴`);
    if (axis.strokeLength !== null) {
      if (!Number.isFinite(axis.strokeLength) || axis.strokeLength <= 0) errors.push(`${axis.name} 轴行程长度必须为正数或未配置`);
      if (axis.type !== 'linear') errors.push(`${axis.name} 轴角度配置不能使用直线行程长度`);
      if (!['user-provided', 'verified'].includes(axis.verificationStatus) || !axis.source) {
        errors.push(`${axis.name} 轴行程长度需要来源和匹配的验证状态`);
      }
    }
    if (axis.machineLimits) {
      const { min, max, unit } = axis.machineLimits;
      if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max || unit !== expectedUnit) {
        errors.push(`${axis.name} 轴机床限位无效`);
      }
      if (axis.verificationStatus !== 'verified' || !axis.source) errors.push(`${axis.name} 轴机床限位需要来源和已验证状态`);
    }
    if (axis.displayRange) {
      const { min, max, unit } = axis.displayRange;
      if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max || unit !== expectedUnit) {
        errors.push(`${axis.name} 轴显示范围无效`);
      }
      if (!['display-only', 'verified'].includes(axis.verificationStatus) || !axis.source) {
        errors.push(`${axis.name} 轴显示范围需要来源和匹配的验证状态`);
      }
      if (axis.verificationStatus === 'verified' && !axis.machineLimits) errors.push(`${axis.name} 轴显示范围不能单独标记为已验证机床限位`);
    }
    if (!VALID_AXIS_VERIFICATION.has(axis.verificationStatus)) errors.push(`${axis.name} 轴验证状态无效`);
    if (axis.verificationStatus === 'user-provided' && axis.strokeLength === null) errors.push(`${axis.name} 轴用户提供状态需要行程长度`);
    if (axis.verificationStatus === 'display-only' && !axis.displayRange) errors.push(`${axis.name} 轴显示状态需要显示范围`);
    if (axis.verificationStatus === 'verified' && !axis.machineLimits) errors.push(`${axis.name} 轴已验证状态需要机床限位`);
    if (axis.motionGroup !== null && axis.motionGroup !== undefined &&
        (typeof axis.motionGroup !== 'string' || !axis.motionGroup.trim())) errors.push(`${axis.name} 轴运动组引用无效`);
    if (axis.sceneComponent !== null && axis.sceneComponent !== undefined &&
        !['x', 'y', 'z'].includes(axis.sceneComponent)) errors.push(`${axis.name} 轴场景坐标分量无效`);
    if (axis.sceneDirection != null && (axis.type !== 'linear' || ![1, -1].includes(axis.sceneDirection))) {
      errors.push(`${axis.name} 轴场景方向无效`);
    }
    if (axis.directionDatum != null && (axis.type !== 'rotary' || typeof axis.directionDatum !== 'string' || !axis.directionDatum.trim())) {
      errors.push(`${axis.name} 回转轴的 CAD 方向引用无效`);
    }
    if (axis.positionDatum !== null && axis.positionDatum !== undefined &&
        (typeof axis.positionDatum !== 'string' || !axis.positionDatum.trim())) errors.push(`${axis.name} 轴安装基准引用无效`);
  }

  const motion = definition.motion;
  if (!Array.isArray(motion?.groups) || !motion.groups.length) {
    errors.push('机床运动链需要按父组在前的顺序定义运动组');
  } else {
    const groups = new Set(), boundAxes = new Set(), groupsById = new Map();
    for (const group of motion.groups) {
      if (!group || typeof group.id !== 'string' || !group.id.trim() || groups.has(group.id)) {
        errors.push('运动组名称缺失或重复');
        continue;
      }
      if (group.parent !== null && !groups.has(group.parent)) errors.push(`运动组 ${group.id} 的父组不存在或未在其前面定义`);
      groups.add(group.id);
      groupsById.set(group.id, group);
      if (group.mountDatum !== null && group.mountDatum !== undefined &&
          (typeof group.mountDatum !== 'string' || !group.mountDatum.trim())) errors.push(`运动组 ${group.id} 的安装基准引用无效`);
      if (!Array.isArray(group.axes)) { errors.push(`运动组 ${group.id} 的轴列表无效`); continue; }
      for (const name of group.axes) {
        if (!names.has(name) || boundAxes.has(name)) errors.push(`运动组 ${group.id} 配置了未知或重复绑定的 ${name} 轴`);
        boundAxes.add(name);
      }
    }
    for (const name of names) if (!boundAxes.has(name)) errors.push(`${name} 轴没有绑定运动组`);
    for (const axis of definition.axes) {
      if (!axis?.motionGroup) continue;
      const group = groupsById.get(axis.motionGroup);
      if (!group?.axes?.includes(axis.name)) errors.push(`${axis.name} 轴配置的运动组未驱动该轴`);
    }
    if (!groups.has(motion.toolCarrier)) errors.push('刀具挂接的运动组不存在');
    if (!groups.has(motion.workCarrier)) errors.push('工件挂接的运动组不存在');
  }

  const referenceFrame = definition.referenceFrame;
  if (referenceFrame && !VALID_REFERENCE_VERIFICATION.has(referenceFrame.verificationStatus)) {
    errors.push('仿真参考坐标验证状态无效');
  }
  if (referenceFrame?.simulationReferenceMm &&
      (!Array.isArray(referenceFrame.simulationReferenceMm) || referenceFrame.simulationReferenceMm.length !== 3 || !referenceFrame.simulationReferenceMm.every(Number.isFinite))) {
    errors.push('仿真参考坐标必须是有限三维毫米坐标');
  }
  if (referenceFrame?.simulationReferenceMm &&
      (referenceFrame.verificationStatus === 'unconfigured' || !referenceFrame.originMeaning || !referenceFrame.source)) {
    errors.push('仿真参考坐标需要说明用途、来源和验证状态');
  }
  if (referenceFrame?.verificationStatus === 'simulation-reference' && !referenceFrame.simulationReferenceMm) {
    errors.push('仿真参考状态需要坐标值');
  }
  if (referenceFrame?.verificationStatus === 'verified' && !referenceFrame.simulationReferenceMm) {
    errors.push('已验证参考坐标需要坐标值');
  }
  return { valid: errors.length === 0, errors };
}

export function validateMachineModelRegistry(models = MACHINE_MODELS) {
  const errors = [];
  const ids = new Set();
  for (const model of models) {
    if (ids.has(model.id)) errors.push(`机床模型 ID 重复：${model.id}`);
    ids.add(model.id);
    const result = validateMachineDefinition(model);
    errors.push(...result.errors.map(error => `${model.id}: ${error}`));
  }
  return { valid: errors.length === 0, errors };
}

export function getMachineModel(id) {
  return MACHINE_MODELS.find(model => model.id === id) || null;
}

export function getMachineKinematics(modelId) {
  const model = getMachineModel(modelId);
  const adapterId = model?.definition.kinematicsAdapterId;
  if (!adapterId) throw new Error(`机床 ${modelId || '未选择'} 没有配置运动学适配器`);
  const adapter = KINEMATICS_ADAPTERS.get(adapterId);
  if (!adapter) throw new Error(`机床运动学适配器未注册：${adapterId}`);
  return adapter;
}

export function modelsForSystem(system) {
  return MACHINE_MODELS.filter(model => model.systems.includes(system));
}

export function originalModelId(system) {
  return system === 'turn' ? 'turn-original' : system === 'five-axis' ? 'dmg75-sinumerik-5x' : 'mill-original';
}
