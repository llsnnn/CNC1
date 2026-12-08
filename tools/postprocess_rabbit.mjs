// 将这份源程序中可重建的工序转换为装配仿真刀尖轨迹。
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { applyFrame, applyRotation, composeFrames, identityFrame, rotationForEuler } from '../kinematics.js';
import { toolDirectionInPart } from '../dmg75-kinematics.js';
import { expandRabbitCycle } from './rabbit_cycles.mjs';

const demo = new URL('../demo/', import.meta.url);
const sourceName = readdirSync(demo).find(name => /^NX2212.*-NC\.mpf$/i.test(name));
const source = readFileSync(new URL(sourceName, demo));
const sha256 = createHash('sha256').update(source).digest('hex');
if (sha256 !== '5fb9ed4a345e53124772c9238cf0b269b6b70a1834787251e5b47aa47cb1d61f') throw new Error('源程序已变化，请重新核对工序和刀具。');
const rows = new TextDecoder('gbk', { fatal: true }).decode(source).trimEnd().split(/\r?\n/);
const operations = [];
for (const [index, line] of rows.entries()) if (/^N\d+ ;Start of Path$/.test(line)) operations.push({ begin: index });
const stock = [220, 200, 190], retract = 280;
const number = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)';
const wordPattern = new RegExp(`^([XYZACFSDGM])(${number})$`);
const axe = ['X', 'Y', 'Z'];
const degrees = ['A', 'C'];
const lines = ['%_N_DMU75_RABBIT_SIM_MPF', ';@BO-CNC CONTINUOUS-C', '; 玉兔摆件，离线仿真专用。请用配套工作区加载。',
  '; 原坐标系、刀具数据和夹具未经实机核对。失真工序另见说明。', 'G17 G90 G94 G40 G710 G54 TRAFOOF', 'M5 M9', `G0 Z${retract}`];
const tools = {};
const ids = new Map();
const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
let previousC = 0, previousTool = 1, motionCount = 0, frameSamples = 0, maxFrameError = 0;
const mm = value => (Math.abs(value) < .0000005 ? 0 : value).toFixed(6);
const vector = (a, b) => a.map((value, index) => value - b[index]);
const distance = (a, b) => Math.hypot(...vector(a, b));
const nearestTurn = (angle, reference) => angle + 360 * Math.round((reference - angle) / 360);

function registerTool(name, type, diameter, corner) {
  if (ids.has(name)) return ids.get(name);
  const id = ids.size + 2;
  const radius = diameter / 2;
  const shape = corner === radius ? 'ball' : corner > 0 ? 'bull' : 'flat';
  const cuttingEnabled = !/Chamfer|Thread|T Cutter/.test(type) && !name.includes('棒棒糖');
  const cuttingLength = name === '钻头-5' ? 25 : name === '点钻-6' ? 6 : 35;
  if (!name || !type || id > 32 || !(radius > 0) || !Number.isFinite(corner) || corner < 0 || corner > radius) throw new Error(`刀具资料不完整：${name}`);
  ids.set(name, id);
  tools[id] = { name, shape, radius, cornerRadius: corner, ballRadius: shape === 'ball' ? radius : 0,
    length: 0, physicalLength: 0, lengthWear: 0, radiusWear: 0, cuttingLength, cuttingEnabled };
  return id;
}

function offsetContour(records, radius) {
  const normal = (a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    return length < 1e-8 ? null : [-dy / length, dx / length];
  };
  const start = records.findIndex(record => record.comp);
  if (start < 0) return 0;
  const end = records.findIndex((record, i) => i > start && !record.comp);
  if (start === 0 || end < 0) throw new Error('无法判定平面补偿进出刀段。');
  const nominal = records.map(record => record.p);
  for (let index = start; index < end; index++) {
    const p = nominal[index];
    const before = normal(nominal[index - 1], p), after = normal(p, nominal[index + 1]);
    if (!before || !after || Math.abs(p[2] - nominal[start][2]) > 1e-8 || records[index].A !== 0 || records[index].C !== 0) {
      throw new Error(`平面补偿条件不成立：${records[index].n}`);
    }
    const divisor = 1 + before[0] * after[0] + before[1] * after[1];
    if (divisor < .25) throw new Error(`平面补偿转角过大：${records[index].n}`);
    records[index].p = [p[0] + radius * (before[0] + after[0]) / divisor,
      p[1] + radius * (before[1] + after[1]) / divisor, p[2]];
  }
  return end - start;
}

function readOperation(chunks, tool) {
  let frame = identityFrame(), tcp = false, f = null, rpm = null, motion = 0;
  let local = null, A = 0, C = 0, comp = false, cycle = null, frameChecked = false, indexed = false;
  let spindle = null, coolant = null, departure = false;
  const moves = [];
  for (const row of chunks) {
    const [, n, code] = /^N(\d+)\s*(.*)$/.exec(row) || [];
    if (n === undefined) throw new Error(`程序行没有块号：${row}`);
    if (/^;.+ Move$|^;Cutting$/.test(code)) departure = code === ';Departure Move';
    if (code === 'TRAORI') { tcp = true; continue; }
    if (code === 'TRAFOOF') { tcp = false; continue; }
    if (code === 'TRANS X0 Y0 Z0') { frame = identityFrame(); continue; }
    if (code.startsWith('AROT ')) {
      const [, axis, value] = new RegExp(`^AROT ([XYZ])(${number})$`).exec(code) || [];
      if (!axis || local) throw new Error(`未识别的旋转位置：N${n} ${code}`);
      const order = [axis, ...axe.filter(item => item !== axis)];
      frame = composeFrames(frame, { rotation: rotationForEuler([Number(value), 0, 0], order), translation: [0, 0, 0] });
      continue;
    }
    if (code.startsWith('MCALL CYCLE')) { cycle = code; continue; }
    if (code === 'MCALL') { cycle = null; continue; }
    if (/^(?:;|$|_|(?:CYCLE832|MSG)\(|SUPA |T="|M[56]$|M30$|G60$|G54$|ORIWKS$|ORIAXES$|CUT3D(?:C|FF)$)/.test(code)) continue;
    const words = {};
    for (const token of code.split(/\s+/)) {
      if (token === 'G41') { comp = true; continue; }
      const parsed = wordPattern.exec(token);
      if (!parsed || Object.hasOwn(words, parsed[1])) throw new Error(`不能转换：N${n} ${code}`);
      words[parsed[1]] = Number(parsed[2]);
    }
    if (words.G === 40) comp = false;
    else if (words.G === 0 || words.G === 1) motion = words.G;
    else if (words.G !== undefined) throw new Error(`未处理的运动方式：N${n} ${code}`);
    if (words.F !== undefined) f = words.F;
    if (words.S !== undefined) rpm = words.S;
    if (words.M === 3) spindle = 1;
    else if (words.M === 8) coolant = true;
    else if (words.M !== undefined) throw new Error(`未处理的辅助动作：N${n} ${code}`);
    // 用源倾斜平面法向核对两个回转轴的正向；展开角度须保留整圈数。
    if (words.A !== undefined) A = -words.A;
    if (words.C !== undefined) C = -words.C;
    if (!axe.some(axis => Object.hasOwn(words, axis))) {
      if (degrees.some(axis => Object.hasOwn(words, axis))) {
        if (local || indexed) throw new Error(`未处理的独立分度：N${n} ${code}`);
        moves.push({ index: true, A, C, n }); indexed = true;
      }
      continue;
    }
    if (!tcp || !indexed) throw new Error(`缺少刀尖变换或初始分度：N${n} ${code}`);
    local = axe.map((axis, i) => words[axis] ?? local?.[i]);
    if (!local.every(Number.isFinite)) throw new Error(`首个坐标不完整：N${n} ${code}`);
    if (!frameChecked && frame.rotation.some((v, i) => Math.abs(v - identityFrame().rotation[i]) > 1e-8)) {
      const normal = applyRotation(frame.rotation, [0, 0, 1]);
      const error = distance(normal, toolDirectionInPart({ A, C }));
      maxFrameError = Math.max(maxFrameError, error); frameSamples++;
      if (error > 1e-3) throw new Error(`倾斜平面与 A/C 不一致：N${n} ${error}`);
    }
    frameChecked = true;
    moves.push({ n, A, C, p: applyFrame(frame, local), motion, f, rpm, spindle, coolant, comp, departure });
    spindle = coolant = null;
    if (cycle) {
      const [X, Y, Z] = local;
      for (const step of expandRabbitCycle(cycle, { X, Y, Z, A, C }, f, rpm)) {
        if (step.dwell !== undefined) moves.push({ dwell: step.dwell });
        else moves.push({ n, A, C, p: applyFrame(frame, [X, Y, step.Z]), motion: step.motion,
          f: step.feed ?? f, rpm: step.rpm ?? rpm, spindle: step.spindle });
      }
    }
  }
  return { moves, compensated: offsetContour(moves.filter(move => move.p), tools[tool].radius) };
}

for (const [index, op] of operations.entries()) {
  const end = operations[index + 1]?.begin ?? rows.length;
  const chunk = rows.slice(op.begin, end);
  const field = expression => chunk.find(line => expression.test(line))?.match(expression)?.[1]?.trim();
  op.name = field(/;Operation\s*:\s*(.*)$/);
  const name = field(/;TOOL NAME\s*:\s*(.*)$/);
  const type = field(/;TOOL TYPE\s*:\s*(.*)$/);
  const diameter = Number(field(/;TOOL DIAMETER\s*:\s*(.*)$/));
  const corner = Number(field(/;TOOL CORNER RADIUS\s*:\s*(.*)$/));
  op.tool = registerTool(name, type, diameter, corner);
  op.source = [op.begin + 1, end];
  op.outputLine = lines.length + 1;
  op.saturation = chunk.filter(line => /\bC-?9999\.9999(?:\s|$)/.test(line)).map(line => line.split(' ', 1)[0]);
  if (op.saturation.length || /等于F值/.test(op.name)) {
    op.skipped = op.saturation.length ? `C 轴角度截断：${op.saturation.join(', ')}` : '同孔攻丝参数对照，螺距 0.002 mm/rev 与 M6×1 不符';
    lines.push(`; 跳过工序 ${index + 1} ${op.name}：${op.skipped}`);
    continue;
  }
  const { moves, compensated } = readOperation(chunk, op.tool);
  lines.push(`; 工序 ${index + 1} ${op.name} / T${op.tool} / 源行 ${op.source[0]}–${op.source[1]}`);
  if (!tools[op.tool].cuttingEnabled) lines.push('; 当前刀具形状资料不足，配套工作区仅回放动作。');
  const first = moves.find(move => move.index);
  if (!first) throw new Error(`没有初始分度：${op.name}`);
  const offset = nearestTurn(first.C, previousC) - first.C;
  lines.push('M5 M9', 'TRAFOOF', `G0 Z${retract}`);
  if (op.tool !== previousTool) lines.push(`T${op.tool} M6`);
  previousTool = op.tool;
  lines.push(`G0 X0 Y0 A${mm(first.A)} C${mm(first.C + offset)}`, 'TRAORI ORIWKS ORIAXES');
  let currentFeed = null, currentRpm = null;
  op.points = 0;
  op.departureFeed = 0;
  op.compensated = compensated;
  for (const move of moves) {
    if (move.index) continue;
    if (move.dwell !== undefined) { lines.push(`G4 F${move.dwell}`); continue; }
    if (move.rpm != null && (move.rpm !== currentRpm || move.spindle != null)) {
      const m = move.spindle == null ? '' : ` M${move.spindle === 0 ? 5 : move.spindle > 0 ? 3 : 4}`;
      lines.push(`S${move.rpm}${m}`);
      currentRpm = move.rpm;
    }
    if (move.coolant) lines.push('M8');
    const feed = move.f !== null && move.f !== currentFeed ? ` F${mm(move.f)}` : '';
    if (move.f !== null) currentFeed = move.f;
    previousC = move.C + offset;
    const departureFeed = move.motion === 1 && move.departure;
    if (departureFeed) op.departureFeed++;
    // 源程序明确标注离开路径时保留进给速度，避免把过渡线切进假设毛坯。
    lines.push(`G${move.motion} ${axe.map((axis, i) => axis + mm(move.p[i])).join(' ')} A${mm(move.A)} C${mm(previousC)}${feed}${departureFeed ? ' ;@BO-CNC NO-CUT' : ''}`);
    if (move.motion && !departureFeed && tools[op.tool].cuttingEnabled) for (let axis = 0; axis < 3; axis++) {
      bounds.min[axis] = Math.min(bounds.min[axis], move.p[axis]); bounds.max[axis] = Math.max(bounds.max[axis], move.p[axis]);
    }
    op.points++; motionCount++;
  }
}
lines.push('M5 M9', 'TRAFOOF', `G0 Z${retract}`, `G0 X0 Y0 A0 C${nearestTurn(0, previousC)}`, 'M30');
const name = 'DMU75_RABBIT_SIM';
const program = { name: `${name}.MPF`, text: `${lines.join('\n')}\n` };
const workspace = { format: 'bo-cnc-workspace', version: 4, system: 'five-axis', program,
  machineModels: { 'five-axis': 'dmg75-sinumerik-5x' },
  settings: { stock, stockShape: 'box', sweepOnly: false, voxelMode: 'sparse', voxelResolutionMm: 2, voxelChunkSize: 16, tool: 1 },
  controller: { tools, workOffsets: { 54: [0, 0, 0] } }, source: { file: sourceName, sha256 },
  simulationNote: '仿真假设矩形毛坯；特殊刀具只回放，原刀路角度截断及异常重复攻丝已单独记录。' };
const report = { sha256, sourceName, sourceLines: rows.length, outputLines: lines.length, motionCount, stock, retract,
  frameSamples, maxFrameError, bounds, toolCount: ids.size, operations };
writeFileSync(new URL(program.name, demo), program.text, 'utf8');
writeFileSync(new URL(`${name}.bo-cnc.json`, demo), JSON.stringify(workspace), 'utf8');
writeFileSync(new URL('../.codex/rabbit-adaptation.json', import.meta.url), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify({ ...report, operations: operations.filter(op => op.skipped) }, null, 2));
