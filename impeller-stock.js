// 日期：2026-11-19，执行者：Codex。将封闭 CAD 网格转换为体素初始化的行区间。
export const IMPELLER_STOCK_ASSET = 'assets/programs/impeller-blank.json';
export const IMPELLER_STOCK_DIMENSIONS = [161, 161, 92];

// 沿 X 求交。对每个三角形只检查 YZ 投影覆盖的行，避免遍历整个体积。
export function meshStockRows(mesh, { width, length, depth, resolution, nx, ny, nz, shape }, zStart = 0, zStop = nz) {
  const { vertices, indices } = mesh || {};
  if (!vertices?.length || !indices?.length) throw new Error('毛坯网格缺少顶点或三角形');
  const crossings = Array.from({ length: ny * (zStop - zStart) }, () => []);
  const x0 = -width / 2 + .5 * resolution;
  // 轻微偏移求交射线，避免射线正好经过离散网格顶点或边。
  const y0 = -length / 2 + (.5 + 1.414213562e-7) * resolution;
  const z0 = -depth + (.5 - 1.732050808e-7) * resolution;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ay = vertices[a + 1], az = vertices[a + 2];
    const by = vertices[b + 1], bz = vertices[b + 2];
    const cy = vertices[c + 1], cz = vertices[c + 2];
    const alongY = by - ay, alongZ = bz - az;
    const acrossY = cy - ay, acrossZ = cz - az;
    const area = alongY * acrossZ - alongZ * acrossY;
    if (Math.abs(area) < 1e-12) continue;
    const sign = Math.sign(area);
    const minY = Math.max(0, Math.ceil((Math.min(ay, by, cy) - y0) / resolution));
    const maxY = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - y0) / resolution));
    const minZ = Math.max(zStart, Math.ceil((Math.min(az, bz, cz) - z0) / resolution));
    const maxZ = Math.min(zStop - 1, Math.floor((Math.max(az, bz, cz) - z0) / resolution));
    for (let z = minZ; z <= maxZ; z++) {
      const dz = z0 + z * resolution - az;
      for (let y = minY; y <= maxY; y++) {
        const dy = y0 + y * resolution - ay;
        const u = (dy * acrossZ - dz * acrossY) / area;
        const v = (alongY * dz - alongZ * dy) / area;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const x = vertices[a] + u * (vertices[b] - vertices[a]) + v * (vertices[c] - vertices[a]);
        crossings[(z - zStart) * ny + y].push({ x, sign });
      }
    }
  }

  return crossings.map(row => {
    row.sort((a, b) => a.x - b.x);
    const ranges = [];
    let winding = 0, start = 0;
    for (const { x, sign } of row) {
      if (winding === 0) start = x;
      winding -= sign;
      // 已归一到外壳朝外的 STL，沿射线只能穿过空气和单层材料。避免把方向错误的内腔填实。
      if (shape === 'custom-mesh' && winding !== 0 && winding !== 1) {
        throw new Error('STL 毛坯截面存在重叠或壳层方向错误，请修补交叉实体并使内腔法线指向空腔。');
      }
      if (winding !== 0) continue;
      const first = Math.max(0, Math.ceil((start - x0) / resolution));
      const end = Math.min(nx, Math.ceil((x - x0) / resolution));
      if (end > first) ranges.push(first, end);
    }
    if (winding !== 0) throw new Error('毛坯网格存在未闭合的截面');
    return ranges;
  });
}
