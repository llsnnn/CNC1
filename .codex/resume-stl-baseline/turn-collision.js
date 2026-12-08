// 车床工件绕 Z 轴回转。刀具网格局部 X 平行工件 Z，局部 Z 沿直径方向。
const DEPTH_TOLERANCE_MM = .02;
const nearestToAxis = (minimum, maximum) => Math.min(Math.max(0, minimum), maximum);

export function inspectTurningProfileContact(profile, length, step, point, components) {
  const tipAxial = point[2], tipRadial = point[0] / 2;
  for (const { component, min, max, rounding } of components) {
    const axialMin = Math.max(-length, tipAxial + min[0]);
    const axialMax = Math.min(0, tipAxial + max[0]);
    if (axialMax - axialMin <= DEPTH_TOLERANCE_MM) continue;
    const coreStart = tipAxial + min[0] + rounding;
    const coreEnd = tipAxial + max[0] - rounding;
    const nearY = nearestToAxis(min[1] + rounding, max[1] - rounding);
    const nearZ = nearestToAxis(tipRadial + min[2] + rounding, tipRadial + max[2] - rounding);
    const coreDistance = Math.hypot(nearY, nearZ);
    const first = Math.max(0, Math.floor((axialMin + length) / step));
    const last = Math.min(profile.length - 2, Math.floor((axialMax + length) / step));
    for (let index = first; index <= last; index++) {
      const start = -length + index * step;
      const low = Math.max(start, axialMin), high = Math.min(start + step, axialMax);
      if (high < low) continue;
      const slope = (profile[index + 1] - profile[index]) / step;
      // 轮廓在每对采样之间线性变化，圆角截面在内侧矩形外扩圆弧。
      // 轴向圆弧与轮廓直线的极值也要检查，否则进给恰在一对采样之间会漏报。
      const stationaryOffset = rounding * Math.abs(slope) / Math.hypot(1, slope);
      const candidates = [low, high, coreStart, coreEnd,
        slope < 0 ? coreStart - stationaryOffset : coreEnd + stationaryOffset];
      for (const axial of candidates) {
        if (axial < low || axial > high) continue;
        const distanceToCore = Math.max(coreStart - axial, 0, axial - coreEnd);
        const sectionRound = Math.sqrt(Math.max(0, rounding ** 2 - distanceToCore ** 2));
        const radialDistance = Math.max(0, coreDistance - sectionRound);
        const stockRadius = profile[index] + slope * (axial - start);
        const penetrationMm = stockRadius - radialDistance;
        if (penetrationMm <= DEPTH_TOLERANCE_MM) continue;
        const scale = coreDistance > 0 ? radialDistance / coreDistance : 0;
        return { component, positionMm: [nearZ * scale, nearY * scale, axial], penetrationMm, stockRadiusMm: stockRadius };
      }
    }
  }
  return null;
}

export function turningSweepMayReachStock(start, end, components, length, radius) {
  const axialMin = Math.min(start[2], end[2]), axialMax = Math.max(start[2], end[2]);
  const radialMin = Math.min(start[0], end[0]) / 2, radialMax = Math.max(start[0], end[0]) / 2;
  return components.some(({ min, max }) => axialMax + max[0] >= -length && axialMin + min[0] <= 0 &&
    Math.hypot(nearestToAxis(min[1], max[1]), nearestToAxis(radialMin + min[2], radialMax + max[2])) < radius);
}
