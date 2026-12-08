import { STLLoader } from 'three/addons/loaders/STLLoader.js';

export const CUSTOM_STOCK_SHAPE = 'custom-mesh';
export const MAX_STL_BYTES = 5_000_084;
const MAX_TRIANGLES = 100_000;

export function checkCustomStockResolution(stock, resolution) {
  if (!Number.isFinite(resolution) || resolution <= 0 || !Array.isArray(stock?.dimensions) ||
      stock.dimensions.length !== 3 || !stock.dimensions.every(size => Number.isFinite(size) && size >= 1 && size <= 500)) {
    throw new Error('STL 毛坯须有三个有效的毫米尺寸，体素尺寸须为正数。');
  }
  const cells = stock.dimensions.reduce((count, size) => count * Math.ceil(size / resolution), 1);
  if (cells > 80_000_000) throw new Error('此 STL 毛坯在当前体素尺寸下超过 8000 万格，请增大体素尺寸。');
}

function bounds(vertices) {
  const minimum = [Infinity, Infinity, Infinity], maximum = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < vertices.length; index++) {
    const value = vertices[index], axis = index % 3;
    if (!Number.isFinite(value)) throw new Error('STL 毛坯含无效坐标。');
    minimum[axis] = Math.min(minimum[axis], value);
    maximum[axis] = Math.max(maximum[axis], value);
  }
  const dimensions = maximum.map((value, index) => value - minimum[index]);
  if (!dimensions.every(value => value >= 1 && value <= 500)) throw new Error('STL 毛坯各轴尺寸须为 1–500 mm。');
  return { minimum, maximum, dimensions };
}

export function normalizeCustomStock(value) {
  const { vertices, indices } = value || {};
  if (!Array.isArray(vertices) || vertices.length < 12 || vertices.length % 3 || vertices.length > MAX_TRIANGLES * 9 ||
      !Array.isArray(indices) || indices.length < 12 || indices.length % 3 || indices.length > MAX_TRIANGLES * 3) {
    throw new Error('STL 毛坯网格格式无效，最多支持 100,000 个三角面。');
  }
  const { minimum, maximum, dimensions } = bounds(vertices);
  if (Math.abs(minimum[0] + maximum[0]) > 1e-5 || Math.abs(minimum[1] + maximum[1]) > 1e-5 || Math.abs(maximum[2]) > 1e-5) {
    throw new Error('工作区 STL 毛坯须以边界框顶面中心为原点。');
  }
  const vertexKeys = new Set();
  for (let index = 0; index < vertices.length; index += 3) {
    const key = vertices.slice(index, index + 3).join(',');
    if (vertexKeys.has(key)) throw new Error('工作区 STL 毛坯含未合并的重复顶点。');
    vertexKeys.add(key);
  }
  const edges = new Map();
  const used = new Set();
  let signedVolume = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const face = indices.slice(index, index + 3);
    if (new Set(face).size !== 3 || !face.every(i => Number.isInteger(i) && i >= 0 && i < vertices.length / 3)) {
      throw new Error('STL 毛坯含无效三角面索引。');
    }
    const [a, b, c] = face.map(i => vertices.slice(3 * i, 3 * i + 3));
    const u = b.map((x, i) => x - a[i]), v = c.map((x, i) => x - a[i]);
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (Math.hypot(...normal) <= 1e-12) throw new Error('STL 毛坯含退化三角面。');
    signedVolume += a[0] * normal[0] + a[1] * normal[1] + a[2] * normal[2];
    for (let side = 0; side < 3; side++) {
      const from = face[side], to = face[(side + 1) % 3];
      used.add(from);
      const key = from < to ? from + ':' + to : to + ':' + from;
      const edge = edges.get(key) || { count: 0, orientation: 0 };
      edge.count++;
      edge.orientation += from < to ? 1 : -1;
      edges.set(key, edge);
    }
  }
  if (used.size !== vertices.length / 3 || [...edges.values()].some(edge => edge.count !== 2 || edge.orientation !== 0)) {
    throw new Error('STL 毛坯须为封闭且朝向一致的三角网格，请在 CAD 中修补缺边或重叠三角面。');
  }
  if (Math.abs(signedVolume) / 6 <= 1e-9) throw new Error('STL 毛坯没有可用的实体体积。');
  const name = typeof value.name === 'string' ? value.name.trim().slice(0, 128) : '';
  const oriented = signedVolume < 0 ? indices.map((number, i) => i % 3 === 0 ? number : indices[i + (i % 3 === 1 ? 1 : -1)]) : [...indices];
  return { name: name || '毛坯.stl', dimensions, vertices: [...vertices], indices: oriented };
}

function asciiStlSource(buffer) {
  // STLLoader 会忽略残缺的后续实体；先检查完整结构，再交给原有加载器读取顶点。
  const source = new TextDecoder().decode(buffer).trim().toLowerCase();
  if (!/^solid\b/.test(source) || source.includes('\0')) throw new Error('文件不是完整的二进制或文本 STL。');
  const number = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?';
  const xyz = '(?:\\s+' + number + '){3}';
  const facet = new RegExp('facet\\s+normal' + xyz + '\\s+outer\\s+loop(?:\\s+vertex' + xyz + '){3}\\s+endloop\\s+endfacet\\b\\s*', 'y');
  const head = /solid\b[^\r\n]*(?:\r?\n|\r)\s*/y;
  const tail = /endsolid\b[^\r\n]*(?:\r?\n|\r|$)\s*/y;
  let offset = 0, count = 0;
  while (offset < source.length) {
    head.lastIndex = offset;
    if (!head.test(source)) throw new Error('文本 STL 的实体开始标记无效。');
    offset = head.lastIndex;
    const first = count;
    facet.lastIndex = offset;
    while (facet.test(source)) {
      offset = facet.lastIndex;
      if (++count > MAX_TRIANGLES) throw new Error('STL 毛坯超过 100,000 个三角面。');
    }
    tail.lastIndex = offset;
    if (count === first || !tail.test(source)) throw new Error('文本 STL 的三角面或实体不完整。');
    offset = tail.lastIndex;
  }
  return source;
}

export function parseCustomStockStl(buffer, name) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 15 || buffer.byteLength > MAX_STL_BYTES) {
    throw new Error('请选择不超过 5 MB 的本地 STL 毛坯。');
  }
  const bytes = buffer.byteLength;
  const binaryCount = bytes >= 84 ? new DataView(buffer).getUint32(80, true) : 0;
  const isBinary = binaryCount > 0 && 84 + binaryCount * 50 === bytes;
  let geometry;
  try {
    geometry = new STLLoader().parse(isBinary ? buffer : asciiStlSource(buffer));
    const points = geometry.getAttribute('position')?.array;
    if (!points || points.length < 36 || points.length > MAX_TRIANGLES * 9 || points.length % 9) {
      throw new Error('STL 毛坯三角面数量无效。');
    }
    const { minimum, maximum } = bounds(points);
    const origin = [minimum[0] / 2 + maximum[0] / 2, minimum[1] / 2 + maximum[1] / 2, maximum[2]];
    const welded = new Map(), vertices = [], indices = [];
    for (let i = 0; i < points.length; i += 3) {
      const point = origin.map((coordinate, axis) => Math.round((points[i + axis] - coordinate) * 1e6) / 1e6);
      const key = point.join(',');
      if (!welded.has(key)) {
        welded.set(key, vertices.length / 3);
        vertices.push(...point);
      }
      indices.push(welded.get(key));
    }
    return normalizeCustomStock({ name, vertices, indices });
  } catch (error) {
    throw new Error(`STL 毛坯无法载入。 ${error.message}`);
  } finally {
    geometry?.dispose();
  }
}
