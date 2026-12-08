import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CUSTOM_STOCK_SHAPE, checkCustomStockResolution, normalizeCustomStock, parseCustomStockStl } from '../custom-stock.js';
import { SparseVoxelStock } from '../sparse-voxel.js';
import { cavityStockFixture, customStockFixture } from './custom-stock-fixture.mjs';

test('二进制与文本 STL 归一到毫米顶面原点，凹口保持空体素', () => {
  const meshes = [false, true].map(binary => parseCustomStockStl(customStockFixture(binary), '工件.stl'));
  for (const mesh of meshes) {
    const { vertices, dimensions } = mesh;
    assert.deepEqual(dimensions, [20, 20, 6]);
    assert.equal(Math.max(...vertices.filter((_, index) => index % 3 === 2)), 0);
    assert.deepEqual(normalizeCustomStock(JSON.parse(JSON.stringify(mesh))), mesh);
    const stock = new SparseVoxelStock({ width: 20, length: 20, depth: 6, resolution: .5, shape: CUSTOM_STOCK_SHAPE, mesh });
    assert.equal(stock.stats().materialVoxels * .5 ** 3, 1536);
    assert.equal(stock.isSolidAt([5, 5, -3]), false);
    assert.equal(stock.isSolidAt([-5, 5, -3]), true);
    assert.equal(stock.cutSegment([-6, 3, -2], [-6, 6, -2], { radius: 1, cuttingLength: 4 }), true);
    assert.equal(stock.isSolidAt([-6, 5, -1]), false);
    assert.equal(stock.isSolidAt([-6, 5, -4]), true);
    assert.equal(stock.exportState().geometry.shape, CUSTOM_STOCK_SHAPE);
  }
});

test('拒绝开口、索引损坏、坐标错位、非法输入和超出体素容量', () => {
  const mesh = parseCustomStockStl(customStockFixture(), '基准.stl');
  assert.throws(() => normalizeCustomStock({ ...mesh, indices: mesh.indices.slice(3) }), /封闭/);
  assert.throws(() => normalizeCustomStock({ ...mesh, indices: [999, ...mesh.indices.slice(1)] }), /索引/);
  assert.throws(() => normalizeCustomStock({ ...mesh, vertices: mesh.vertices.map((value, i) => i % 3 === 2 ? value + 1 : value) }), /原点/);
  assert.throws(() => parseCustomStockStl(new TextEncoder().encode('broken STL text').buffer, '错误.stl'), /完整/);
  assert.throws(() => checkCustomStockResolution({ dimensions: [500, 500, 500] }, .25), /增大体素尺寸/);
  for (const invalid of [NaN, Infinity, -1, 0]) assert.throws(() => checkCustomStockResolution(mesh, invalid), /正数/);
});

test('带 BOM、前导空白和大写关键字的文本 STL 可以导入，尾部残缺时整件拒绝', () => {
  const stl = new TextDecoder().decode(customStockFixture());
  const encode = text => new TextEncoder().encode(text).buffer;
  const reference = parseCustomStockStl(encode(stl), '文本.stl');
  assert.deepEqual(parseCustomStockStl(encode('\uFEFF\n      ' + stl.toUpperCase()), '文本.stl'), reference);
  assert.throws(() => parseCustomStockStl(encode(stl + '\nsolid leftover\n facet normal 0 0 1'), '残缺.stl'), /不完整/);
  assert.throws(() => parseCustomStockStl(encode(stl.replace(/\bvertex\b/, 'badvertex')), '残缺.stl'), /不完整/);
  const truncated = customStockFixture(true).slice(0, -1);
  assert.throws(() => parseCustomStockStl(truncated, '残缺.stl'), /完整/);
});

test('跨 Z 分块的密闭内腔保持空心，材料断点逐块还原且不能套用到不同原坯', () => {
  const mesh = parseCustomStockStl(cavityStockFixture(true), '空腔.stl');
  const create = (mesh, resolution = .5) => new SparseVoxelStock({
    width: 20, length: 20, depth: 12, chunkSize: 8, resolution, shape: CUSTOM_STOCK_SHAPE, mesh,
  });
  const stock = create(mesh);
  const initialVolume = 20 * 20 * 12 - 10 * 10 * 6;
  assert.equal(stock.materialVoxels * .5 ** 3, initialVolume);
  assert.equal(stock.isSolidAt([0, 0, -6]), false);
  assert.equal(stock.isSolidAt([0, 0, -10]), true);
  assert.equal(stock.isSolidAt([0, 0, -1]), true);
  assert.equal(stock.cutSegment([0, 0, 0], [0, 0, -4], { radius: 1, cuttingLength: 5 }), true);
  assert.equal(stock.isSolidAt([0, 0, -1]), false);
  assert.equal(stock.cutSegment([0, 0, -4], [1, 1, -5], { radius: 1, cuttingLength: 1 }), false);
  const snapshot = stock.exportState();
  const restored = create(normalizeCustomStock(JSON.parse(JSON.stringify(mesh))));
  restored.importState(JSON.parse(JSON.stringify(snapshot)));
  assert.deepEqual(restored.exportState(), snapshot);
  for (const [key, chunk] of stock.chunks) assert.deepEqual(restored.chunks.get(key).data, chunk.data);
  const other = create(normalizeCustomStock({ ...mesh, vertices: mesh.vertices.map((v, i) =>
    i % 3 === 0 && Math.abs(v) === 5 ? v + 1 : v) }));
  assert.throws(() => other.importState(snapshot), /占用/);
  restored.reset();
  assert.equal(restored.materialVoxels * .5 ** 3, initialVolume);
  assert.equal(restored.isSolidAt([0, 0, -6]), false);
  assert.equal(restored.isSolidAt([0, 0, -1]), true);
  assert.throws(() => create(parseCustomStockStl(cavityStockFixture(false), '内壳反向.stl')), /壳层方向/);
});
