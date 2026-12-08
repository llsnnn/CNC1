import fs from 'node:fs';
import { interpretSinumerikAsync } from '../sinumerik.js';

const source = fs.readFileSync(new URL('../demo/DMU75_MIXED_SURFACE_SIM_FIXED.MPF', import.meta.url), 'utf8');
const original = fs.readFileSync(new URL('../demo/DMU75_MIXED_SURFACE_SIM.MPF', import.meta.url), 'utf8');
const originalHash = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(original, 'utf8').digest('hex').toUpperCase());
const result = await interpretSinumerikAsync(source, {
  start: [0, 0, 50],
  rotaryAxes: ['A', 'C'],
  tools: { 1: { radius: 6, physicalLength: 0 } },
});
const points = result.points;
const finite = value => Number.isFinite(value);
const moves = [];
for (let i = 1; i < points.length; i += 1) {
  const previous = points[i - 1].p;
  const current = points[i].p;
  moves.push({
    distance: Math.hypot(...current.map((value, axis) => value - previous[axis])),
    rapid: Boolean(points[i].rapid || points[i - 1].rapid),
    fromLine: points[i - 1].line,
    toLine: points[i].line,
  });
}
const longWorkMoves = moves.filter(move => !move.rapid && move.distance > 50).sort((a, b) => b.distance - a.distance);
const invalid = points.filter(point => !point.p?.every(finite) || (point.programPosition && !point.programPosition.every(finite)));
const directions = points.map(point => point.toolAxis).filter(vector => Array.isArray(vector) && vector.length >= 3);
const directionErrors = directions.filter(vector => Math.abs(Math.hypot(...vector.slice(0, 3)) - 1) > 1e-3);
const transformed = new Set([2037, 2038, 8049, 8050, 10053, 10054, 20073, 20074, 22077, 22078, 24081, 24082, 26085, 26086]);
const originalLines = original.split(/\r?\n/);
const header = [
  '; DMU75_MIXED_SURFACE_SIM_FIXED.MPF',
  '; 修正版：将原刀路中的长距离退刀/换层过渡改为 G0，保留原加工端点和刀轴向量。',
  '; 仅用于仿真验证；真实机床使用前仍须复核 TCP、软限位、夹具/刀柄净空和进给参数。',
  '; 原文件：DMU75_MIXED_SURFACE_SIM.MPF；转换源行：2037, 2038, 8049, 8050, 10053, 10054, 20073, 20074, 22077, 22078, 24081, 24082, 26085, 26086',
];
const expectedLines = [header[0], ...header.slice(1)];
for (let index = 1; index < originalLines.length; index += 1) {
  const sourceLineNumber = index + 1;
  let line = originalLines[index];
  if (transformed.has(sourceLineNumber)) line = line.replace(/^\s*G1\b/i, 'G0');
  expectedLines.push(line);
}
const diffMatchesPlan = source === expectedLines.join('\n');
const report = {
  passed: diffMatchesPlan && result.issue === null && invalid.length === 0 && directionErrors.length === 0 && longWorkMoves.length === 0,
  originalSha256: originalHash,
  diffMatchesPlan,
  rapidTransitionSourceLines: [...transformed],
  issue: result.issue,
  points: points.length,
  blocks: result.blocks.length,
  rapidPoints: points.filter(point => point.rapid).length,
  workSegments: points.filter(point => point.workSegment).length,
  g641Points: points.filter(point => point.modal?.pathRounding?.mode === 'G641').length,
  diagnostics: result.diagnostics.map(item => ({ line: item.line, code: item.code })),
  invalidCoordinates: invalid.length,
  directionSamples: directions.length,
  directionUnitErrors: directionErrors.length,
  longWorkMovesOver50Mm: longWorkMoves,
  first: points[0]?.p,
  last: points.at(-1)?.p,
  lastLine: points.at(-1)?.line,
};
fs.writeFileSync(new URL('./verify-mixed-surface-fixed.json', import.meta.url), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(report, null, 2));
if (!report.passed) process.exitCode = 1;
