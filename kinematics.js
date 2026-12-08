// 日期：2026-11-21；执行者：Codex。
// 中性的三维坐标、旋转链与插补工具；不依赖控制器语法或机床品牌。

const RAD = Math.PI / 180;

const finiteVector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

export function identityFrame() {
  return { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] };
}

export function rotateAroundAxis(point, pivot, axis, degrees) {
  if (!finiteVector(point) || !finiteVector(pivot) || !finiteVector(axis) || !Number.isFinite(degrees)) {
    throw new Error('旋转输入必须是有限三维向量');
  }
  const length = Math.hypot(...axis);
  if (length < 1e-12) throw new Error('旋转轴方向不能为零');
  const [x, y, z] = axis.map(value => value / length);
  const angle = degrees * RAD, cosine = Math.cos(angle), sine = Math.sin(angle);
  const [px, py, pz] = point.map((value, index) => value - pivot[index]);
  const dot = x * px + y * py + z * pz;
  const cross = [y * pz - z * py, z * px - x * pz, x * py - y * px];
  return [px * cosine + cross[0] * sine + x * dot * (1 - cosine) + pivot[0],
    py * cosine + cross[1] * sine + y * dot * (1 - cosine) + pivot[1],
    pz * cosine + cross[2] * sine + z * dot * (1 - cosine) + pivot[2]];
}

export function transformRotaryChain(point, axes, rotary = {}, inverse = false) {
  if (!finiteVector(point) || !Array.isArray(axes)) throw new Error('旋转链输入无效');
  const chain = inverse ? [...axes].reverse() : axes;
  return chain.reduce((current, item) => rotateAroundAxis(current, item.pivot, item.direction,
    (inverse ? -1 : 1) * (Number(rotary[item.name]) || 0)), [...point]);
}

export function rotationForEuler(angles, order) {
  if (!finiteVector(angles) || !Array.isArray(order) || order.length !== 3 ||
      new Set(order).size !== 3 || order.some(axis => !['X', 'Y', 'Z'].includes(axis))) {
    throw new Error('欧拉旋转顺序或角度无效');
  }
  let frame = identityFrame();
  for (let index = 0; index < 3; index++) {
    const angle = angles[index] * RAD, cosine = Math.cos(angle), sine = Math.sin(angle);
    const next = order[index] === 'X'
      ? [1, 0, 0, 0, cosine, -sine, 0, sine, cosine]
      : order[index] === 'Y'
        ? [cosine, 0, sine, 0, 1, 0, -sine, 0, cosine]
        : [cosine, -sine, 0, sine, cosine, 0, 0, 0, 1];
    frame = composeFrames(frame, { rotation: next, translation: [0, 0, 0] });
  }
  return frame.rotation;
}

export function composeFrames(left, right) {
  const a = left.rotation, b = right.rotation;
  const rotation = Array.from({ length: 9 }, (_, index) => {
    const row = Math.floor(index / 3), column = index % 3;
    return a[row * 3] * b[column] + a[row * 3 + 1] * b[3 + column] + a[row * 3 + 2] * b[6 + column];
  });
  const translated = applyRotation(a, right.translation);
  return { rotation, translation: left.translation.map((value, index) => value + translated[index]) };
}

export function applyRotation(rotation, vector) {
  if (!finiteVector(vector) || !Array.isArray(rotation) || rotation.length !== 9 || !rotation.every(Number.isFinite)) {
    throw new Error('坐标变换矩阵或向量无效');
  }
  return [rotation[0] * vector[0] + rotation[1] * vector[1] + rotation[2] * vector[2],
    rotation[3] * vector[0] + rotation[4] * vector[1] + rotation[5] * vector[2],
    rotation[6] * vector[0] + rotation[7] * vector[1] + rotation[8] * vector[2]];
}

export function applyFrame(frame, point) {
  const rotated = applyRotation(frame.rotation, point);
  return rotated.map((value, index) => value + frame.translation[index]);
}

export function inverseFrame(frame, point) {
  const shifted = point.map((value, index) => value - frame.translation[index]);
  const matrix = frame.rotation;
  return [matrix[0] * shifted[0] + matrix[3] * shifted[1] + matrix[6] * shifted[2],
    matrix[1] * shifted[0] + matrix[4] * shifted[1] + matrix[7] * shifted[2],
    matrix[2] * shifted[0] + matrix[5] * shifted[1] + matrix[8] * shifted[2]];
}

export function interpolateVector(first, second, fraction) {
  return first.map((value, index) => value + (second[index] - value) * fraction);
}
