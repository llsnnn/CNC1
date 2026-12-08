// 日期：2026-11-23；执行者：Codex。验证统一机床定义及参数来源边界。
import assert from 'node:assert/strict';
import test from 'node:test';
import { getMachineKinematics, getMachineModel, MACHINE_MODELS, validateMachineDefinition, validateMachineModelRegistry } from '../machine-models.js';

test('现有机床模型都满足统一配置契约并保持可按系统查询', () => {
  const result = validateMachineModelRegistry();
  assert.deepEqual(result, { valid: true, errors: [] });
  assert.deepEqual(MACHINE_MODELS.map(model => model.id), [
    'mill-original', 'turn-original', 'haas-mill', 'dmg75-sinumerik-5x',
  ]);
  assert.deepEqual(getMachineModel('turn-original').definition.axes.map(axis => axis.name), ['X', 'Z']);
});

test('车床 X 轴保留直径编程语义，机床限位保持未配置', () => {
  const xAxis = getMachineModel('turn-original').definition.axes[0];
  assert.equal(xAxis.coordinateMode, 'diameter');
  assert.equal(xAxis.unit, 'mm');
  assert.equal(xAxis.machineLimits, null);
  assert.equal(xAxis.verificationStatus, 'unconfigured');
});

test('各机型从刀具及工件挂点回溯到床身的运动组符合装配', () => {
  const expected = {
    'mill-original': [['spindle:Z'], ['table:X,Y']],
    'haas-mill': [['spindle:Z'], ['table:X,Y']],
    'turn-original': [['turret:X,Z'], ['chuck:']],
    'dmg75-sinumerik-5x': [['spindle:', 'zSlide:Z', 'xSlide:X', 'ySlide:Y'], ['table:', 'cPlate:C', 'aBody:A']],
  };
  for (const model of MACHINE_MODELS) {
    const { groups, toolCarrier, workCarrier } = model.definition.motion;
    const branch = carrier => {
      const result = [];
      for (let id = carrier; id !== null;) {
        const group = groups.find(item => item.id === id);
        result.push(`${id}:${group.axes.join(',')}`);
        id = group.parent;
      }
      return result;
    };
    assert.deepEqual([branch(toolCarrier), branch(workCarrier)], expected[model.id]);
  }
});

test('DMU 运动组安装基准与每根轴的场景映射都由机型配置指定', () => {
  const definition = getMachineModel('dmg75-sinumerik-5x').definition;
  const groups = Object.fromEntries(definition.motion.groups.map(group => [group.id, group]));
  assert.equal(groups.spindle.mountDatum, 'spindleInterface');
  assert.equal(groups.aBody.mountDatum, 'aPivot');
  assert.equal(groups.cPlate.mountDatum, 'cPivot');
  assert.equal(groups.table.mountDatum, 'origin');
  const axes = Object.fromEntries(definition.axes.map(axis => [axis.name, axis]));
  assert.deepEqual(['X', 'Y', 'Z'].map(name => [axes[name].motionGroup, axes[name].sceneComponent,
    axes[name].sceneDirection, axes[name].positionDatum]), [
    ['xSlide', 'x', 1, 'spindleInterface'],
    ['ySlide', 'z', -1, 'spindleInterface'],
    ['zSlide', 'y', 1, 'spindleInterface'],
  ]);
  assert.deepEqual(['A', 'C'].map(name => [axes[name].motionGroup, axes[name].directionDatum,
    axes[name].positionDatum]), [
    ['aBody', 'aAxisCad', 'aPivot'],
    ['cPlate', 'cAxisCad', 'cPivot'],
  ]);
});

test('运动组校验报告断开的设备、循环依赖、重复驱动和未绑定的轴', () => {
  const model = getMachineModel('haas-mill');
  const motion = { groups: [
    { id: 'table', parent: 'head', axes: ['X'] },
    { id: 'head', parent: 'table', axes: ['X', 'Q'] },
    { id: 'head', parent: null, axes: [] },
  ], toolCarrier: 'head', workCarrier: 'absent' };
  const checked = validateMachineDefinition({ ...model, definition: { ...model.definition, motion } });
  assert.equal(checked.valid, false);
  for (const reason of ['父组', '名称缺失或重复', '重复绑定的 X', '未知或重复绑定的 Q', 'Z 轴没有绑定', '工件挂接']) {
    assert.ok(checked.errors.some(message => message.includes(reason)), checked.errors.join('；'));
  }
});

test('DMU 75 区分用户提供行程、显示角度范围和仿真参考原点', () => {
  const definition = getMachineModel('dmg75-sinumerik-5x').definition;
  const axes = Object.fromEntries(definition.axes.map(axis => [axis.name, axis]));
  assert.deepEqual(['X', 'Y', 'Z'].map(name => axes[name].strokeLength), [750, 650, 560]);
  for (const name of ['X', 'Y', 'Z']) {
    assert.equal(axes[name].verificationStatus, 'user-provided');
    assert.equal(axes[name].machineLimits, null);
    assert.equal(axes[name].source, '用户提供的行程长度');
  }
  assert.deepEqual(axes.A.displayRange, { min: -110, max: 110, unit: 'deg' });
  assert.deepEqual(axes.C.displayRange, { min: -360, max: 360, unit: 'deg' });
  for (const name of ['A', 'C']) {
    assert.equal(axes[name].verificationStatus, 'display-only');
    assert.equal(axes[name].machineLimits, null);
  }
  assert.deepEqual(definition.referenceFrame.simulationReferenceMm, [0, 0, 466]);
  assert.equal(definition.referenceFrame.verificationStatus, 'simulation-reference');
});

test('机床注册解析运动学、回转限位与默认机床原点', () => {
  const model = getMachineModel('dmg75-sinumerik-5x');
  const kinematics = getMachineKinematics(model.id);
  assert.equal(kinematics.modelId, model.id);
  assert.deepEqual(kinematics.rotaryAxes, model.definition.axes.filter(axis => axis.type === 'rotary').map(axis => axis.name));
  assert.deepEqual(kinematics.defaultMachineOrigin(30), [0, 0, 436]);
  assert.equal(kinematics.motionFraction({ duration: 2, motionSeconds: 1 }, 0.5), 1);
  assert.equal(typeof kinematics.interpolatePose, 'function');
  assert.equal(typeof kinematics.partTipFromMachineTip, 'function');
  assert.equal(kinematics.toolTableSize, 32);
  assert.throws(() => getMachineKinematics('mill-original'), /没有配置运动学适配器/);
});

test('机床定义拒绝与回转轴结构不一致的运动学适配器', () => {
  const model = getMachineModel('dmg75-sinumerik-5x');
  const invalid = {
    ...model,
    definition: {
      ...model.definition,
      axes: model.definition.axes.filter(axis => axis.name !== 'C'),
    },
  };
  const result = validateMachineDefinition(invalid);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes('机床回转轴定义与运动学适配器不一致'));
});

test('机型能力区分整机代理和稀疏体素刀具碰撞', () => {
  assert.equal(getMachineModel('dmg75-sinumerik-5x').capabilities.collision, 'display-aabb-proxies');
  assert.equal(getMachineModel('dmg75-sinumerik-5x').capabilities.toolStockCollision, 'sparse-voxel-swept');
  assert.equal(getMachineModel('mill-original').capabilities.toolStockCollision, 'heightfield-sampled-sweep');
  assert.equal(getMachineModel('haas-mill').capabilities.toolStockCollision, 'heightfield-sampled-sweep');
  assert.equal(getMachineModel('turn-original').capabilities.toolStockCollision, 'turn-profile-sampled-sweep');
});

test('机床定义拒绝重复轴、无效单位和没有来源的已验证限位', () => {
  const original = getMachineModel('mill-original');
  const x = original.definition.axes[0];
  const invalid = {
    ...original,
    definition: {
      ...original.definition,
      axes: [
        { ...x, unit: 'deg', verificationStatus: 'verified', machineLimits: { min: -10, max: 10, unit: 'deg' } },
        { ...x },
      ],
    },
  };
  const result = validateMachineDefinition(invalid);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(error => error.includes('轴名称重复')));
  assert.ok(result.errors.some(error => error.includes('轴单位必须为 mm')));
  assert.ok(result.errors.some(error => error.includes('需要来源和已验证状态')));
});

test('机床定义把仿真参考坐标与实机原点区分并诊断畸形输入', () => {
  const original = getMachineModel('mill-original');
  const malformed = {
    ...original,
    definition: {
      ...original.definition,
      axes: [null, { ...original.definition.axes[0], verificationStatus: 'confirmed' }],
      referenceFrame: {
        simulationReferenceMm: [0, 0, Number.NaN],
        originMeaning: '仿真坐标',
        verificationStatus: 'simulation-reference',
        source: '本地测试',
      },
    },
  };
  const result = validateMachineDefinition(malformed);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(error => error.includes('轴定义必须为对象')));
  assert.ok(result.errors.some(error => error.includes('轴验证状态无效')));
  assert.ok(result.errors.some(error => error.includes('仿真参考坐标必须是有限三维毫米坐标')));
});

test('行程或显示范围缺少来源及匹配状态时不能通过配置校验', () => {
  const original = getMachineModel('mill-original');
  const invalid = {
    ...original,
    definition: {
      ...original.definition,
      axes: [
        { ...original.definition.axes[0], strokeLength: 100 },
        ...original.definition.axes.slice(1),
      ],
    },
  };
  const result = validateMachineDefinition(invalid);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(error => error.includes('行程长度需要来源和匹配的验证状态')));
});
