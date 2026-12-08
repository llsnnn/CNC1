// 夹具以毛坯顶面中心为原点，单位 mm，XYZ 始终随工件运动。
import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { OBB } from 'three/addons/math/OBB.js';

export function normalizeFixtureBoxes(input = []) {
  if (!Array.isArray(input)) throw new Error('矩形夹具配置必须为列表');
  const finiteVector = values => Array.isArray(values) && values.length === 3 && values.every(Number.isFinite);
  return input.map((box, index) => {
    if (!finiteVector(box?.center) || !finiteVector(box?.size) || box.size.some(n => n <= 0)) {
      throw new Error(`夹具体 ${index + 1} 需要有限的 XYZ 中心和三个正尺寸（mm）`);
    }
    return { center: [...box.center], size: [...box.size] };
  });
}

export function prepareFixtureBoxes(boxes) {
  return boxes.map(({ center, size }) => new OBB(new Vector3(...center), new Vector3(...size).multiplyScalar(.5)));
}

// 读取原三轴铣床实际绘制的球体、圆柱和锥台，刀长缩放只作用于轴向尺寸。
export function axialMeshSections(mesh, role, scale, axialScale) {
  const p = mesh.geometry.parameters;
  const sphere = mesh.geometry.type === 'SphereGeometry';
  const height = sphere ? p.radius * 2 : p.height;
  const base = mesh.position.y - height / 2;
  const count = sphere ? 16 : p.radiusTop === p.radiusBottom ? 1 : 4;
  const radiusAt = fraction => sphere
    ? 2 * p.radius * Math.sqrt(Math.max(0, fraction * (1 - fraction)))
    : p.radiusBottom + (p.radiusTop - p.radiusBottom) * fraction;
  return Array.from({ length: count }, (_, i) => {
    const low = i / count, high = (i + 1) / count;
    return { role, lower: (base + low * height) * axialScale / scale,
      upper: (base + high * height) * axialScale / scale,
      radius: Math.max(radiusAt(low), radiusAt(high)) / scale };
  });
}

export function inspectFixtureContacts(boxes, tip, direction, components, margin = 0) {
  // 每段刀具先用轴向包围盒筛选，再用转过 45° 的另一组包围面收紧圆柱角部。
  // 旋转来自工件系中的刀轴，圆柱包络与主轴动画相位无关。
  const rotation = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), direction);
  const basis = new Matrix3().setFromMatrix4(new Matrix4().makeRotationFromQuaternion(rotation));
  const diagonal = basis.clone().multiply(new Matrix3().setFromMatrix4(new Matrix4().makeRotationZ(Math.PI / 4)));
  for (const component of components) {
    const height = component.upper - component.lower;
    const center = tip.clone().addScaledVector(direction, component.lower + height / 2);
    const radius = component.radius + margin;
    const halfSize = new Vector3(radius, radius, height / 2 + margin);
    const first = new OBB(center, halfSize, basis), second = new OBB(center, halfSize, diagonal);
    const index = boxes.findIndex(box => first.intersectsOBB(box) && second.intersectsOBB(box));
    if (index >= 0) return { status: 'collision', target: 'fixture', method: 'oriented-envelope-fixture',
      contacts: [{ component: component.role, fixtureNumber: index + 1, tipPositionMm: tip.toArray(), envelopeMarginMm: margin }] };
  }
  return { status: 'clear', target: 'fixture', method: 'oriented-envelope-fixture', contacts: [] };
}

export function inspectLinearFixtureSweep(boxes, start, end, components) {
  // 固定刀轴时，刀段中心应进入按半径扩大的圆角矩形，同时满足轴向高度约束。
  const delta = end.clone().sub(start);
  const xyTravel = Math.hypot(delta.x, delta.y);
  let earliest = null;
  for (const [index, box] of boxes.entries()) {
    const p = start.clone().sub(box.center), half = box.halfSize;
    for (const part of components) {
      const r = part.radius;
      let enter = 0, leave = 1;
      const axes = [
        [p.x, delta.x, -half.x - r, half.x + r],
        [p.y, delta.y, -half.y - r, half.y + r],
        [p.z, delta.z, -half.z - part.upper, half.z - part.lower],
      ];
      for (const [position, speed, low, high] of axes) {
        if (!speed) {
          if (position < low || position > high) { enter = Infinity; break; }
        } else {
          const a = (low - position) / speed, b = (high - position) / speed;
          enter = Math.max(enter, Math.min(a, b));
          leave = Math.min(leave, Math.max(a, b));
          if (enter > leave) break;
        }
      }
      if (enter > leave) continue;
      const x = p.x + enter * delta.x, y = p.y + enter * delta.y;
      const offsetX = x - Math.max(-half.x, Math.min(half.x, x));
      const offsetY = y - Math.max(-half.y, Math.min(half.y, y));
      const radius2 = r * r;
      const tolerance = 16 * Number.EPSILON * Math.max(1, radius2);
      if (offsetX ** 2 + offsetY ** 2 > radius2 + tolerance) {
        // 已进入外接矩形，但仍在某个角的圆弧外。若线段能进入圆角矩形，首先会触及此圆弧。
        if (!xyTravel) continue;
        const dx = delta.x / xyTravel, dy = delta.y / xyTravel;
        const projection = -(offsetX * dx + offsetY * dy);
        const perpendicular = offsetX * dy - offsetY * dx;
        const discriminant = radius2 - perpendicular ** 2;
        if (projection < 0 || discriminant < -tolerance) continue;
        const distance = projection - Math.sqrt(Math.max(0, discriminant));
        enter += Math.max(0, distance) / xyTravel;
        if (enter > leave + 8 * Number.EPSILON) continue;
        enter = Math.min(enter, leave);
      }
      if (!earliest || enter < earliest.fraction) {
        earliest = { fraction: enter, component: part.role, fixtureNumber: index + 1 };
      }
    }
  }
  const method = 'linear-cylindrical-fixture-sweep';
  if (!earliest) return { status: 'clear', method };
  const { fraction, component, fixtureNumber } = earliest;
  return { status: 'collision', method, fraction, collision: { status: 'collision', method, target: 'fixture',
    contacts: [{ component, fixtureNumber, tipPositionMm: start.clone().addScaledVector(delta, fraction).toArray(), envelopeMarginMm: 0 }] } };
}
