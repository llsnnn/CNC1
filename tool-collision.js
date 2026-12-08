// 日期：2026-11-23；执行者：Codex。使用稀疏体素检查非切削刀具外形与剩余材料接触。
import { Matrix4, Triangle, Vector3 } from 'three';

const MODEL_SCALE = 2.1;

// 将高度场三角片裁到实际还有材料、且非切削刀段能到达的高度，再判断与刀段圆截面的相交。
function contactOnHeightTriangle(vertices, level, center, radius) {
  const clipped = [];
  for (let index = 0; index < 3; index++) {
    const a = vertices[index], b = vertices[(index + 1) % 3];
    if (a.z >= level) clipped.push(new Vector3(a.x, a.y, 0));
    if ((a.z > level && b.z < level) || (a.z < level && b.z > level)) {
      const fraction = (level - a.z) / (b.z - a.z);
      clipped.push(new Vector3(a.x + fraction * (b.x - a.x), a.y + fraction * (b.y - a.y), 0));
    }
  }
  for (let index = 2; index < clipped.length; index++) {
    const triangle = new Triangle(clipped[0], clipped[index - 1], clipped[index]);
    if (!triangle.getArea()) continue;
    const nearest = triangle.closestPointToPoint(center, new Vector3());
    if (nearest.distanceToSquared(center) < radius ** 2) return [nearest.x, nearest.y, level];
  }
  return null;
}

export function inspectHeightFieldToolStock(surface, tip, components, margin = 0) {
  if (!surface?.values || !Array.isArray(components) || !components.length || !Array.isArray(tip) || tip.length !== 3 ||
      !tip.every(Number.isFinite) || !Number.isFinite(margin) || margin < 0) {
    return { status: 'unavailable', reason: '当前姿态缺少刀具外形或已加工的毛坯高度数据' };
  }
  const { nx, ny, cellX, cellY, startX, startY, values, depth } = surface;
  if (!Number.isInteger(nx) || nx <= 0 || !Number.isInteger(ny) || ny <= 0 || values.length !== (nx + 1) * (ny + 1) ||
      ![cellX, cellY, startX, startY, depth].every(Number.isFinite) || cellX <= 0 || cellY <= 0 || depth <= 0 ||
      components.some(component => !Number.isFinite(component?.lower) || !Number.isFinite(component?.upper) ||
        !Number.isFinite(component?.radius) || component.lower < 0 || component.upper <= component.lower || component.radius <= 0)) {
    return { status: 'unavailable', reason: '当前高度场或刀具碰撞几何参数无效' };
  }
  const center = new Vector3(tip[0], tip[1], 0);
  const rowX = (i, j) => surface.rowStartX ? surface.rowStartX[j] + i * surface.rowCellX[j] : startX + i * cellX;
  const vertex = (x, i, j) => new Vector3(x, startY + j * cellY, values[j * (nx + 1) + i]);
  const contacts = [];
  for (const { role, lower, upper, radius } of components) {
    if (contacts.some(hit => hit.component === role)) continue;
    const sweptRadius = radius + margin;
    // 避免把铣穿后上下表面重合的零厚度格子误当成实体。
    const level = Math.max(-depth, tip[2] + lower) + 1e-8;
    if (level > 0 || tip[2] + upper <= level) continue;
    const firstRow = Math.max(0, Math.ceil((tip[1] - sweptRadius - startY) / cellY) - 1);
    const lastRow = Math.min(ny - 1, Math.floor((tip[1] + sweptRadius - startY) / cellY));
    let contact = null;
    for (let j = firstRow; j <= lastRow && !contact; j++) {
      for (let i = 0; i < nx && !contact; i++) {
        const ax = rowX(i, j), bx = rowX(i + 1, j), cx = rowX(i, j + 1), dx = rowX(i + 1, j + 1);
        if (Math.min(ax, cx) > tip[0] + sweptRadius || Math.max(bx, dx) < tip[0] - sweptRadius) continue;
        const a = vertex(ax, i, j), b = vertex(bx, i + 1, j);
        const c = vertex(cx, i, j + 1), d = vertex(dx, i + 1, j + 1);
        const point = contactOnHeightTriangle([a,b,c], level, center, radius) ||
          contactOnHeightTriangle([b,d,c], level, center, radius);
        if (point) contact = { component: role, positionMm: point, cell: [i, j], componentRadiusMm: radius };
      }
    }
    if (contact) contacts.push({ ...contact, sweepMarginMm: margin });
  }
  return { status: contacts.length ? 'collision' : 'clear', method: 'current-heightfield-triangles', contacts };
}

export function inspectToolStockContacts({ voxelStock, stockMatrixWorld, toolMatrixWorld, workOriginSceneY, components, margin = 0 }) {
  if (!voxelStock || !stockMatrixWorld || !toolMatrixWorld || !Array.isArray(components) || components.length === 0) {
    return { status: 'unavailable', reason: '当前毛坯或刀具没有可检查的非切削体素几何' };
  }
  if (!Number.isFinite(margin) || margin < 0) throw new Error('刀具扫掠余量必须是非负有限数');
  if (![workOriginSceneY, voxelStock.resolution, voxelStock.width, voxelStock.length, voxelStock.depth]
    .every(Number.isFinite) || voxelStock.resolution <= 0) {
    throw new Error('刀具碰撞检查的毛坯参数无效');
  }

  const stockLocalFromTool = new Matrix4().copy(stockMatrixWorld).invert().multiply(toolMatrixWorld);
  const toolLocalFromStock = stockLocalFromTool.clone().invert();
  const resolution = voxelStock.resolution;
  const radiusTolerance = Math.sqrt(3) * resolution / 2;
  const broadPhaseExpansion = radiusTolerance + margin;
  const voxel = new Vector3();
  const voxelAxesInTool = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
    .map(axis => new Vector3(...axis).transformDirection(toolLocalFromStock));
  const contacts = [];
  const axisSizes = [voxelStock.nx, voxelStock.ny, voxelStock.nz];
  const axisOffsets = [voxelStock.width / 2, voxelStock.length / 2, voxelStock.depth];

  for (const component of components) {
    if (!Number.isFinite(component.lower) || !Number.isFinite(component.upper) ||
        !Number.isFinite(component.radius) || component.lower < 0 || component.upper <= component.lower || component.radius <= 0) {
      throw new Error(`刀具碰撞部件定义无效：${component.role || '未命名'}`);
    }
    const lowerScene = component.lower * MODEL_SCALE;
    const upperScene = component.upper * MODEL_SCALE;
    const radiusScene = component.radius * MODEL_SCALE;
    const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const x of [-radiusScene, radiusScene]) for (const y of [lowerScene, upperScene]) for (const z of [-radiusScene, radiusScene]) {
      const stockPoint = new Vector3(x, y, z).applyMatrix4(stockLocalFromTool);
      const millimeters = [stockPoint.x / MODEL_SCALE, -stockPoint.z / MODEL_SCALE,
        (stockPoint.y - workOriginSceneY) / MODEL_SCALE];
      for (let axis = 0; axis < 3; axis++) {
        bounds.min[axis] = Math.min(bounds.min[axis], millimeters[axis]);
        bounds.max[axis] = Math.max(bounds.max[axis], millimeters[axis]);
      }
    }

    const minimum = bounds.min.map((value, axis) => Math.floor((value - broadPhaseExpansion + axisOffsets[axis]) / resolution) - 1);
    const maximum = bounds.max.map((value, axis) => Math.floor((value + broadPhaseExpansion + axisOffsets[axis]) / resolution) + 1);
    const start = minimum.map((value, axis) => Math.max(0, value));
    const end = maximum.map((value, axis) => Math.min(axisSizes[axis] - 1, value));
    let contact = null;

    for (let z = start[2]; z <= end[2] && !contact; z++) {
      for (let y = start[1]; y <= end[1] && !contact; y++) {
        for (let x = start[0]; x <= end[0]; x++) {
          if (!voxelStock.isSolidIndex(x, y, z)) continue;
          const [partX, partY, partZ] = voxelStock.coordinate(x, y, z);
          voxel.set(partX * MODEL_SCALE, workOriginSceneY + partZ * MODEL_SCALE, -partY * MODEL_SCALE)
            .applyMatrix4(toolLocalFromStock);
          const axial = voxel.y / MODEL_SCALE;
          const radial = Math.hypot(voxel.x, voxel.z) / MODEL_SCALE;
          const radialGap = Math.max(0, radial - component.radius);
          const axialGap = axial < component.lower ? component.lower - axial
            : axial > component.upper ? axial - component.upper : 0;
          const centerToComponentDistance = Math.hypot(radialGap, axialGap);
          const normal = new Vector3(
            radial > 1e-12 ? voxel.x / MODEL_SCALE / radial * radialGap : 0,
            axial < component.lower ? -axialGap : axial > component.upper ? axialGap : 0,
            radial > 1e-12 ? voxel.z / MODEL_SCALE / radial * radialGap : 0,
          );
          if (centerToComponentDistance > 1e-12) normal.multiplyScalar(1 / centerToComponentDistance);
          const voxelSupport = resolution / 2 * voxelAxesInTool.reduce((sum, axis) => sum + Math.abs(normal.dot(axis)), 0);
          if (centerToComponentDistance > voxelSupport + margin) continue;
          contact = {
            component: component.role || 'unspecified',
            voxel: [x, y, z],
            positionMm: [partX, partY, partZ],
            axialMm: axial,
            radialMm: radial,
            componentRadiusMm: component.radius,
            componentAxialRangeMm: [component.lower, component.upper],
            centerToComponentDistanceMm: centerToComponentDistance,
            voxelSupportMm: voxelSupport,
            clearanceAfterVoxelBoundMm: centerToComponentDistance - voxelSupport - margin,
            sweepMarginMm: margin,
          };
          break;
        }
      }
    }
    if (contact) contacts.push(contact);
  }

  return {
    status: contacts.length ? 'collision' : 'clear',
    method: 'sparse-voxel-center-sampling',
    voxelResolutionMm: resolution,
    conservativeToleranceMm: radiusTolerance,
    contacts,
  };
}
