// 日期：2026-11-17；执行者：Codex。
// NX 总装中 A 沿场景 X、C 沿场景 Y。控制器显示角采用右手约定，行程仍待机床参数核对。

export const DMG75_KINEMATICS = Object.freeze({
  modelId: 'dmg75-sinumerik-5x',
  controllerProfile: 'sinumerik-840dsl',
  units: 'mm',
  // 控制器逻辑刀表与 CAD 中能否辨认出物理刀库分开设置。
  toolTableSize: 32,
  rotaryAxes: Object.freeze({
    A: Object.freeze({ axis: 'A', sceneAxis: 'x', direction: 1, min: -110, max: 110, verified: false, evidence: 'NX 总装 2955895_DUMMY 与 2737664 夹紧环同轴支承面' }),
    C: Object.freeze({ axis: 'C', sceneAxis: 'y', direction: 1, min: -360, max: 360, verified: false, evidence: 'NX 总装 2927927 台盘同轴圆柱面；显示范围尚待机床参数核对' }),
  }),
});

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

export function forwardDmg75({ xyz = [0, 0, 0], rotary = {} } = {}) {
  const checked = validateDmg75Axes(rotary);
  if (!checked.ok) return { ok: false, diagnostics: checked.diagnostics };
  return { ok: true, xyz: xyz.slice(0, 3), rotary: checked.axes, toolAxis: toolAxisFromDmg75(checked.axes),
    convention: 'A about scene X, C about scene Y; display convention pending verified DMU datum axes' };
}
