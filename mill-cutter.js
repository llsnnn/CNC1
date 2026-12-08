// 刀尖为轴向零点；显示、体素和刀具检查共用毫米截面。
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;

// 当前五轴模型的基准刀尖距主轴接口，实测总成沿用同一挂接基准。
export const MILL_NOMINAL_MOUNT_MM = 334 / 2.1;

export function resolveMillAssembly(geometry, cutter = resolveMillCutter(geometry)) {
  if (geometry.assembly == null) return { source: 'default' };
  const { shankDiameter, holderDiameter, holderStart } = geometry.assembly;
  const mount = MILL_NOMINAL_MOUNT_MM + finite(geometry.physicalLength, 0);
  if (![shankDiameter, holderDiameter, holderStart].every(value => Number.isFinite(value) && value > 0)) {
    return { source: 'invalid', issue: '填写三项正数尺寸，或清空全部尺寸使用仿真默认。' };
  }
  if (holderStart < cutter.cuttingLength || holderStart >= mount) {
    return { source: 'invalid', issue: `刀柄起点须不小于有效刃长 ${cutter.cuttingLength} mm，且小于刀尖至主轴接口距离 ${mount.toFixed(3)} mm。` };
  }
  const components = [{ role: 'holder', lower: holderStart, upper: mount, radius: holderDiameter / 2 }];
  if (holderStart > cutter.cuttingLength) {
    components.unshift({ role: 'shank', lower: cutter.cuttingLength, upper: holderStart, radius: shankDiameter / 2 });
  }
  return { source: 'measured', components };
}

export function resolveMillCutter(geometry = {}) {
  const shape = ['flat', 'ball', 'bull', 'taper-ball'].includes(geometry.shape) ? geometry.shape : 'flat';
  const radius = Math.max(.001, Math.abs(finite(geometry.radius, 1)) || 1);
  const cornerRadius = clamp(finite(geometry.cornerRadius, 0), 0, radius);
  const ballRadius = Math.max(.001, Math.abs(finite(geometry.ballRadius, 0)) || radius);
  const taperAngle = shape === 'taper-ball' ? clamp(finite(geometry.taperAngle, 3), 0, 45) : 0;
  const radians = taperAngle * Math.PI / 180;
  const taper = Math.tan(radians);
  // 球冠与外扩锥面在球心下方相切；用同一半径和切线斜率连接。
  const tangentHeight = ballRadius * (1 - Math.sin(radians));
  const tangentRadius = ballRadius * Math.cos(radians);
  const crownHeight = shape === 'bull' ? cornerRadius : shape === 'ball' || shape === 'taper-ball' ? tangentHeight : 0;
  const requestedLength = finite(geometry.cuttingLength, 35);
  const cuttingLength = Math.max(crownHeight, requestedLength > 0 ? requestedLength : 35);
  const endRadius = shape === 'taper-ball' ? tangentRadius + taper * (cuttingLength - tangentHeight)
    : shape === 'ball' ? ballRadius : radius;
  return { shape, radius, cornerRadius, ballRadius, taperAngle, taper, tangentHeight, tangentRadius, crownHeight, cuttingLength, endRadius };
}

export function millCutterRadiusAt(profile, axial) {
  const { shape, radius, cornerRadius, ballRadius, taper, tangentHeight, tangentRadius } = profile;
  if ((shape === 'taper-ball' || shape === 'ball') && axial < tangentHeight) {
    return Math.sqrt(Math.max(0, ballRadius ** 2 - (axial - ballRadius) ** 2));
  }
  if (shape === 'taper-ball') return tangentRadius + taper * (axial - tangentHeight);
  if (shape === 'ball') return ballRadius;
  if (shape === 'bull' && axial < cornerRadius) {
    return radius - cornerRadius + Math.sqrt(Math.max(0, cornerRadius ** 2 - (axial - cornerRadius) ** 2));
  }
  return radius;
}

export function millCutterContour(profile) {
  const { crownHeight, cuttingLength, endRadius } = profile;
  const contour = [[0, 0]];
  const baseRadius = millCutterRadiusAt(profile, 0);
  if (baseRadius > 0) contour.push([baseRadius, 0]);
  if (crownHeight > 0) {
    // 用角度均匀采样圆弧，让靠近刀尖的网格也能跟随径向曲率。
    const ball = profile.shape !== 'bull';
    const circleRadius = ball ? profile.ballRadius : profile.cornerRadius;
    const arcAngle = Math.PI / 2 - profile.taperAngle * Math.PI / 180;
    for (let index = 1; index <= 32; index++) {
      const height = index === 32 ? crownHeight : circleRadius * (1 - Math.cos(index / 32 * arcAngle));
      contour.push([millCutterRadiusAt(profile, height), height]);
    }
  }
  if (cuttingLength > crownHeight) contour.push([endRadius, cuttingLength]);
  contour.push([0, cuttingLength]);
  return contour;
}
