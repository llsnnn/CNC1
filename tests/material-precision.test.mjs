import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SparseVoxelStock } from '../sparse-voxel.js';

const dimensions = { width: 20, length: 12, depth: 6 };
const slot = { xStart: -5, xEnd: 5, depth: 3 };
const tools = [
  { shape: 'flat', radius: 2, cuttingLength: 5 },
  { shape: 'ball', radius: 2, ballRadius: 2, cuttingLength: 5 },
  { shape: 'bull', radius: 2, cornerRadius: 1, cuttingLength: 5 },
  { shape: 'taper-ball', radius: 2, ballRadius: 2, taperAngle: 20, cuttingLength: 5 },
];
const resolutions = [1, .5, .25];
const volumeErrorLimits = [10, 5, 3];
const epsilon = 1e-8;

// 用圆弧和直线的闭式积分计算，不读取生产刀具轮廓或扫掠取样。
function slotReference(tool) {
  const { radius, shape } = tool;
  const roundRadius = shape === 'bull' ? tool.cornerRadius : tool.ballRadius;
  const baseRadius = shape === 'bull' ? radius - roundRadius : 0;
  const angle = (tool.taperAngle ?? 0) * Math.PI / 180;
  const slope = Math.tan(angle);
  const crownHeight = roundRadius === undefined ? 0 : roundRadius * (1 - Math.sin(angle));
  const joinRadius = roundRadius === undefined ? radius : baseRadius + roundRadius * Math.cos(angle);
  const radiusAt = height => height < crownHeight
    ? baseRadius + Math.sqrt(height * (2 * roundRadius - height))
    : joinRadius + slope * (height - crownHeight);

  let integralRadius = 0;
  let integralRadiusSquared = 0;
  if (roundRadius !== undefined) {
    const h = Math.min(slot.depth, crownHeight);
    const center = h - roundRadius;
    const radial = Math.sqrt(h * (2 * roundRadius - h));
    const integralArc = (center * radial + roundRadius ** 2 * (Math.asin(center / roundRadius) + Math.PI / 2)) / 2;
    integralRadius = baseRadius * h + integralArc;
    integralRadiusSquared = baseRadius ** 2 * h + 2 * baseRadius * integralArc + roundRadius * h ** 2 - h ** 3 / 3;
  }
  const d = Math.max(0, slot.depth - crownHeight);
  integralRadius += joinRadius * d + slope * d ** 2 / 2;
  integralRadiusSquared += joinRadius ** 2 * d + joinRadius * slope * d ** 2 + slope ** 2 * d ** 3 / 3;
  // 每个平行于顶面的截面是胶囊形，面积为 2 L r(z) + π r(z)^2。
  const volume = 2 * (slot.xEnd - slot.xStart) * integralRadius + Math.PI * integralRadiusSquared;
  return { radiusAt, volume };
}

function measureSlot(tool, resolution, reference) {
  const stock = new SparseVoxelStock({ ...dimensions, resolution, chunkSize: 8 });
  const p0 = [slot.xStart, 0, -slot.depth];
  const p1 = [slot.xEnd, 0, -slot.depth];
  assert.equal(stock.cutSegment(p0, p1, tool), true);
  const { removedVoxels, removedVolumeMm3 } = stock.stats();
  assert.equal(stock.cutSegment(p0, p1, tool), false, '重复同一刀路应保持已切材料');
  assert.equal(stock.stats().removedVoxels, removedVoxels);

  const sideX = Math.floor(stock.nx / 2);
  const capY = Math.floor(stock.ny / 2);
  let predicted = 0;
  let missed = 0;
  let extra = 0;
  let maximumMissedPenetrationMm = 0;
  let maximumWallEdgeErrorMm = 0;
  let maximumCapEdgeErrorMm = 0;
  let lowestSlotFace = 0;

  for (let iz = 0; iz < stock.nz; iz++) {
    const z = stock.coordinate(0, 0, iz)[2];
    const height = z + slot.depth;
    const radius = height >= 0 ? reference.radiusAt(height) : -1;
    let positiveY = 0;
    let negativeY = 0;
    let rightX = slot.xEnd;
    for (let iy = 0; iy < stock.ny; iy++) for (let ix = 0; ix < stock.nx; ix++) {
      const [x, y] = stock.coordinate(ix, iy, iz);
      const xOffset = Math.max(slot.xStart - x, 0, x - slot.xEnd);
      const radial = Math.hypot(xOffset, y);
      const expected = radial <= radius + epsilon;
      const removed = !stock.isSolidIndex(ix, iy, iz);
      predicted += Number(expected);
      if (expected && !removed) {
        missed++;
        maximumMissedPenetrationMm = Math.max(maximumMissedPenetrationMm, radius - radial);
      }
      if (!expected && removed) extra++;
      if (!removed) continue;
      if (ix === sideX) {
        positiveY = Math.max(positiveY, y + resolution / 2);
        negativeY = Math.max(negativeY, -y + resolution / 2);
        if (iy === capY) lowestSlotFace = Math.min(lowestSlotFace, z - resolution / 2);
      }
      if (iy === capY) rightX = Math.max(rightX, x + resolution / 2);
    }
    if (height < 0) continue;
    const y = stock.coordinate(0, capY, iz)[1];
    const capExtent = Math.sqrt(Math.max(0, radius ** 2 - y ** 2));
    maximumWallEdgeErrorMm = Math.max(maximumWallEdgeErrorMm, Math.abs(positiveY - radius), Math.abs(negativeY - radius));
    if (radius >= Math.abs(y)) {
      maximumCapEdgeErrorMm = Math.max(maximumCapEdgeErrorMm, Math.abs(rightX - slot.xEnd - capExtent));
    }
  }

  const volumeErrorPercent = (removedVolumeMm3 / reference.volume - 1) * 100;
  assert.equal(removedVoxels, predicted - missed + extra);
  assert.equal(extra, 0, '整段连续刀具包络外应无过切体素中心');
  assert.ok(maximumMissedPenetrationMm <= resolution / 4 + epsilon, '漏切中心不得深于刀位采样允许的边界带');
  assert.ok(maximumWallEdgeErrorMm <= resolution * .75 + epsilon);
  assert.ok(maximumCapEdgeErrorMm <= resolution * .75 + epsilon);
  assert.ok(Math.abs(lowestSlotFace + slot.depth) <= epsilon, '中心线附近切削应触及槽底但保留下一层');
  return { resolution, removedVolumeMm3, volumeErrorPercent, predicted, missed, extra,
    maximumMissedPenetrationMm, maximumWallEdgeErrorMm, maximumCapEdgeErrorMm };
}

for (const tool of tools) {
  test(`${tool.shape} 连续直槽的解析体积与三档稀疏体素边界`, () => {
    const reference = slotReference(tool);
    if (tool.shape === 'flat') assert.ok(Math.abs(reference.volume - 3 * (40 + 4 * Math.PI)) < epsilon);
    assert.ok(reference.volume > 0);
    const rows = resolutions.map(resolution => measureSlot(tool, resolution, reference));
    console.log(JSON.stringify({ tool: tool.shape, exactVolumeMm3: reference.volume, rows }));
    for (const [index, { resolution, volumeErrorPercent }] of rows.entries()) {
      assert.ok(Math.abs(volumeErrorPercent) <= volumeErrorLimits[index],
        `${resolution} mm 档的本样例体积误差超出 ${volumeErrorLimits[index]}%`);
    }
  });
}

const python = process.env.BO_CNC_OCP_PYTHON;
test('离线 OCCT 实体差集与四种连续直槽闭式体积一致', { skip: !python }, () => {
  const script = fileURLToPath(new URL('./material_precision_ocp.py', import.meta.url));
  const run = spawnSync(python, ['-B', '-X', 'utf8', script], {
    input: JSON.stringify({ dimensions, slot, tools }), encoding: 'utf8', timeout: 30000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const actual = JSON.parse(run.stdout);
  assert.deepEqual(actual.map(row => row.tool), tools.map(tool => tool.shape));
  console.log(JSON.stringify({ occt: actual }));
  for (const [index, row] of actual.entries()) {
    const expected = slotReference(tools[index]).volume;
    assert.equal(row.valid, true, row.tool);
    assert.equal(row.sweptSolids, 1, row.tool);
    assert.equal(row.remainingSolids, 1, row.tool);
    assert.ok(Math.abs(row.sweepVolumeMm3 - expected) < 1e-5, row.tool);
    assert.ok(Math.abs(row.removedVolumeMm3 - expected) < 1e-5, row.tool);
  }
});
