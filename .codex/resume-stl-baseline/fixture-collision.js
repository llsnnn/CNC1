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
  // 三轴固定刀轴。将每个圆截面保守外包成正八边形，沿线段连续求与夹具的相交区间。
  // 矩形与正八边形的组合只需检查 X、Y、X+Y、X-Y 四个平面方向和刀轴高度。
  const delta = end.clone().sub(start);
  let earliest = null;
  for (const [index, box] of boxes.entries()) {
    const p = start.clone().sub(box.center), half = box.halfSize;
    for (const part of components) {
      const r = part.radius, diagonal = half.x + half.y + Math.SQRT2 * r;
      let enter = 0, leave = 1;
      const axes = [
        [p.x, delta.x, -half.x - r, half.x + r],
        [p.y, delta.y, -half.y - r, half.y + r],
        [p.x + p.y, delta.x + delta.y, -diagonal, diagonal],
        [p.x - p.y, delta.x - delta.y, -diagonal, diagonal],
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
      if (enter <= leave && (!earliest || enter < earliest.fraction)) {
        earliest = { fraction: enter, component: part.role, fixtureNumber: index + 1 };
      }
    }
  }
  const method = 'linear-octagonal-fixture-sweep';
  if (!earliest) return { status: 'clear', method };
  const { fraction, component, fixtureNumber } = earliest;
  return { status: 'collision', method, fraction, collision: { status: 'collision', method, target: 'fixture',
    contacts: [{ component, fixtureNumber, tipPositionMm: start.clone().addScaledVector(delta, fraction).toArray(), envelopeMarginMm: 0 }] } };
}
