import fs from 'node:fs';
import { interpretSinumerikAsync } from '../sinumerik.js';
const text = fs.readFileSync('./demo/DMU75_MIXED_SURFACE_SIM.MPF', 'utf8');
const result = await interpretSinumerikAsync(text, { start: [0,0,50], rotaryAxes: ['A','C'], tools: { 1: { radius: 6, physicalLength: 0 } } });
const finite = value => Number.isFinite(value);
const points = result.points;
const positions = points.map(point => point.p || []).filter(p => p.length >= 3);
const invalid = points.filter(point => !point.p?.every(finite) || (point.programPosition && !point.programPosition.every(finite)));
const distances = [];
const workDistances = [], rapidDistances = [];
const jumps = [];
for (let i=1;i<positions.length;i++) {
  const distance = Math.hypot(...positions[i].map((v,j)=>v-positions[i-1][j]));
  const fromSource=points[i-1].programPosition, toSource=points[i].programPosition;
  const sourceDistance=fromSource&&toSource?Math.hypot(...toSource.map((v,j)=>v-fromSource[j])):null;
  distances.push(distance);
  (points[i].rapid || points[i - 1].rapid ? rapidDistances : workDistances).push(distance);
  jumps.push({ i, distance, sourceDistance, fromLine: points[i-1].line, toLine: points[i].line,
    rapid: !!points[i].rapid, from: positions[i-1], to: positions[i],
    fromSource: points[i-1].programPosition, toSource: points[i].programPosition,
    fromRotary: points[i-1].modal?.rotary, toRotary: points[i].modal?.rotary });
}
const sorted = [...distances].sort((a,b)=>a-b);
const q = p => sorted[Math.min(sorted.length-1, Math.floor((sorted.length-1)*p))] ?? 0;
const max = values => values.length ? Math.max(...values) : 0;
const xyz = [0,1,2].map(i => [Math.min(...positions.map(p=>p[i])), Math.max(...positions.map(p=>p[i]))]);
const ac = ['A','C'].map(k => { const vals=points.map(p=>p.modal?.rotary?.[k]).filter(finite); return [Math.min(...vals),Math.max(...vals),vals.length]; });
const orientations = points.map(p=>p.toolAxis || p.orientation || p.axisVector).filter(v=>Array.isArray(v)&&v.length>=3);
const orientErr = orientations.filter(v=>Math.abs(Math.hypot(...v.slice(0,3))-1)>1e-3).length;
const modalModes = [...new Set(points.map(p=>p.modal?.pathRounding?.mode).filter(Boolean))];
const rapid = points.filter(p=>p.rapid).length;
const work = points.filter(p=>p.workSegment).length;
const blended = points.filter(p=>p.modal?.pathRounding?.mode === 'G641' && p.tipInPart && p.programPosition &&
  Math.hypot(...p.tipInPart.map((value, index) => value - p.programPosition[index])) > 1e-7).length;
const duplicateSteps = distances.filter(distance => distance <= 1e-9).length;
const sourceG1 = (text.match(/^\s*G1\b/gim) || []).length;
const m6 = (text.match(/\bM6\b/gi)||[]).length;
const m30 = (text.match(/\bM30\b/gi)||[]).length;
const final = points.at(-1);
const nonRapidLongMoves = jumps.filter(move => !move.rapid && move.distance > 50).length;
const passed = !result.issue && invalid.length === 0 && orientErr === 0 && work === sourceG1 && m30 === 1;
console.log(JSON.stringify({
  passed, issue: result.issue, points: points.length, blocks: result.blocks.length,
  sourceG1,
  diagnostics: result.diagnostics.map(d=>({line:d.line,code:d.code})),
  distanceMm: {min:q(0),p50:q(.5),p95:q(.95),max:q(1),maxWork:max(workDistances),maxRapid:max(rapidDistances)},
  warnings: {nonRapidMovesOver50Mm: nonRapidLongMoves},
  longestMoves: jumps.sort((a,b)=>b.distance-a.distance).slice(0,8),
  bounds: {xyz, ac, orientationSamples: orientations.length, orientationUnitErrors: orientErr},
  rapidPoints: rapid, workSegments: work, blendedPoints: blended, duplicateSteps, modes: modalModes, m6, m30,
  first: points[0]?.p, last: final?.p, lastLine: final?.line, lastModal: final?.modal,
  finiteErrors: invalid.length
}, null, 2));
