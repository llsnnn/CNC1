// 日期：2026-11-19，执行者：Codex。用原始MPF、装配运动学和AP238体素毛坯抽查刀杆间隙。
import fs from 'node:fs';
import { Matrix4, Vector3 } from 'three';
import { SparseVoxelStock } from '../sparse-voxel.js';
import { interpretSinumerik } from '../sinumerik.js';

const workspace = JSON.parse(fs.readFileSync('demo/DMU75_IMPELLER_FULL_SIM.bo-cnc.json', 'utf8'));
const blank = JSON.parse(fs.readFileSync('assets/programs/impeller-blank.json', 'utf8'));
const mpf = fs.readFileSync('demo/DMU75_IMPELLER_FULL_SIM.MPF', 'utf8');
const stock = new SparseVoxelStock({ width: 161, length: 161, depth: 92, resolution: 1, chunkSize: 16,
  shape: 'impeller-preform', mesh: { vertices: blank.vertices, indices: blank.indices } });
const result = interpretSinumerik(mpf, { tools: workspace.controller.tools, start: [0, 0, 50] });
if (result.issue) throw new Error(result.issue);
const scale = 2.1, workOriginY = 28 + 92 * scale;
const cfg = JSON.parse(fs.readFileSync('assets/machines/dmg75/assembly.json', 'utf8'));
const basis = new Matrix4().set(...cfg.axesCad.x, 0, ...cfg.axesCad.z, 0, ...cfg.axesCad.y.map(value => -value), 0, 0, 0, 0, 1);
const cad = new Matrix4().makeTranslation(0, 28, 0).multiply(basis).multiply(new Matrix4().makeScale(scale, scale, scale))
  .multiply(new Matrix4().makeTranslation(...cfg.workAnchorCadMm.map(value => -value)));
const sceneCadPoint = point => new Vector3(...point).applyMatrix4(cad);
const aPivot = sceneCadPoint(cfg.aPivotCadMm), cPivot = sceneCadPoint(cfg.cPivotCadMm);
const axisA = new Vector3(...cfg.aAxisCad).transformDirection(basis);
const axisC = new Vector3(...cfg.cAxisCad).transformDirection(basis);
const workLocal = (point, rotary) => point.clone().sub(aPivot).applyAxisAngle(axisA, -rotary.A * Math.PI / 180).add(aPivot)
  .sub(cPivot).applyAxisAngle(axisC, -rotary.C * Math.PI / 180).add(cPivot);
const scenePoint = point => new Vector3(point[0] * scale, workOriginY + point[2] * scale, -point[1] * scale);
const toStock = point => [point.x / scale, -point.z / scale, (point.y - workOriginY) / scale];
const candidates = result.points.filter(point => !point.rapid && point.spindle !== 0 && point.toolGeometry);
const indexes = [0, .001, .01, .05, .1, .25, .5, .75, .9, .99, 1].map(fraction => Math.floor((candidates.length - 1) * fraction));
const selected = [...new Set(indexes)].map(index => candidates[index]);
const sourcePositions = JSON.parse(fs.readFileSync('demo/impeller-toolpaths.json', 'utf8')).steps
  .flatMap(step => step.paths.flatMap(path => path.positions.map((position, index) => ({
    position: [position[0], position[1], position[2] + blank.source.blankDatumZMm], axis: path.directions[index],
  }))));
const checkCylinder = (tip, axis, from, to, radius) => {
  let contacts = 0, first = null, minSignedClearance = Infinity;
  const angular = Math.max(24, Math.ceil(2 * Math.PI * radius / .5));
  const u = (Math.abs(axis[2]) < .9 ? new Vector3(-axis[1], axis[0], 0) : new Vector3(1, 0, 0)).normalize();
  const v = new Vector3().crossVectors(new Vector3(...axis), u).normalize();
  for (let axial = from; axial <= to; axial += .5) for (let i = 0; i < angular; i++) {
    const theta = i / angular * Math.PI * 2;
    const point = tip.map((value, j) => value + axis[j] * axial + radius * (u.getComponent(j) * Math.cos(theta) + v.getComponent(j) * Math.sin(theta)));
    const inside = stock.isSolidAt(point);
    if (inside) { contacts++; first ??= { axial, point }; }
    const normal = point.map((value, j) => value - tip[j] - axis[j] * axial);
    const center = tip.map((value, j) => value + axis[j] * axial);
    const idx = stock.index(center);
    const voxel = stock.coordinate(...idx);
    const radialDistance = Math.hypot(...voxel.map((value, j) => value - center[j] - axis[j] * axis.reduce((sum, a, k) => sum + a * (value - center[k]), 0)));
    if (inside) minSignedClearance = Math.min(minSignedClearance, -Math.min(radius, Math.abs(radialDistance - radius)));
  }
  return { axialRangeMm: [from, to], radiusMm: radius, contacts, first };
};
const samples = selected.map(point => {
  const rotary = { A: point.rotary.A || 0, C: point.rotary.C || 0 };
  const localTip = workLocal(scenePoint(point.p), rotary);
  const localAxisPoint = workLocal(scenePoint(point.p).add(new Vector3(0, 1, 0)), rotary);
  const axisVector = localAxisPoint.sub(localTip).normalize();
  const axis = [axisVector.x, -axisVector.z, axisVector.y];
  const tip = toStock(localTip);
  let sourceMatch = { distance: Infinity, axisError: Infinity };
  for (const source of sourcePositions) {
    const distance = Math.hypot(...source.position.map((value, index) => value - tip[index]));
    if (distance >= sourceMatch.distance) continue;
    sourceMatch = { distance, axisError: Math.hypot(...source.axis.map((value, index) => value - axis[index])) };
  }
  const geometry = point.toolGeometry;
  const bladeRadius = geometry.shape === 'taper-ball' ? geometry.ballRadius : geometry.radius;
  const holderRadius = 27 / scale;
  return { line: point.line + 1, tool: point.tool, position: point.p, rotary, tipInStock: tip, axisInStock: axis,
    closestSourcePointDeviationMm: sourceMatch.distance, closestSourceAxisError: sourceMatch.axisError,
    shank: checkCylinder(tip, axis, geometry.cuttingLength + .5, geometry.cuttingLength + 24, bladeRadius * .9),
    holder: checkCylinder(tip, axis, 90, 145, holderRadius) };
});
const report = { date: new Date().toISOString(), method: 'initial AP238 preform, centerline radial samples every 0.5mm and circumference <=0.5mm spacing; voxel resolution 1mm', resolution: 1,
  initialMaterialVoxels: stock.materialVoxels, cuttingPoints: candidates.length, samples };
fs.writeFileSync('.codex/impeller-clearance-offline.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify({ initialMaterialVoxels: report.initialMaterialVoxels, cuttingPoints: report.cuttingPoints,
  samples: samples.map(({ line, tool, rotary, tipErrorMm, shank, holder }) => ({ line, tool, rotary, tipErrorMm,
    shaftContacts: shank.contacts, firstShaftContact: shank.first, holderContacts: holder.contacts, firstHolderContact: holder.first })) }, null, 2));
