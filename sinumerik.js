// 日期：2026-11-17；执行者：Codex。
// 将程序块转换为可回放的直线轴、旋转轴与辅助事件。
import { applyFrame, composeFrames, identityFrame, inverseFrame, rotationForEuler, applyRotation } from './kinematics.js';
import { DMG75_SIMULATION_KINEMATICS } from './dmg75-kinematics.js';
import { createNumericScope, expandNumericAddresses, numericValue, splitNcArguments, stripNcComment, takeStatement } from './sinumerik-syntax.js';
import { resolveDrillCycle } from './sinumerik-cycles.js';
import { arcGeometry, arcPlaneAxes, intersectOffsets } from './nc.js';

export { SINUMERIK_SEMANTIC_COVERAGE, getSinumerikSemanticCoverage } from './sinumerik-capabilities.js';

const NUMBER = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[Ee][+-]?\\d+)?';
const WORD = new RegExp(`([A-Z])\\s*=?\\s*(${NUMBER})`, 'gi');
const DIRECTION_WORD = new RegExp(`([ABC]3)\\s*=\\s*(${NUMBER})`, 'gi');
const CENTER_WORD = new RegExp(`([IJK])\\s*=\\s*(AC|IC)\\s*\\(\\s*(${NUMBER})\\s*\\)`, 'gi');
const ARC_WORD = new RegExp(`(CR|AR|TURN)\\s*=\\s*(${NUMBER})`, 'gi');
const PATH_DISTANCE_WORD = new RegExp(`\\b(ADISPOS|ADIS)\\s*=\\s*(${NUMBER})`, 'gi');
const COMMAND = /^(MCALL|CYCLE(?:800|832|82|83|84)|TRAORI|TRAFOOF|ORIWKS|ORIAXES|ORIVECT|MSG|FNORM|SUPA|CUT2D|CUT3DC|CUT3DFF)\b/i;
const FRAME_GROUP = /^(TRANS|ATRANS|ROT|AROT)\b/i;
// CAM 常见的定点 XYZAC 段用一次匹配读取。长度限制保证快路径中数值是有限的。
const FIXED = '(-?\\d{1,12}\\.\\d{1,12})';
const LINEAR_XYZAC = new RegExp(`^G([01]) X${FIXED} Y${FIXED} Z${FIXED} A${FIXED} C${FIXED}(?: F${FIXED})?$`);
const LINEAR_G_CODES = [[0], [1]];
const NO_M_CODES = [];
const LINES_PER_SLICE = 512;
const CONTINUOUS_C_HEADER = ';@BO-CNC CONTINUOUS-C';
const SPECIAL_WORD = /\b(?:CYCLE\d+|TRAORI|TRAFOOF|ORIWKS|ORIAXES|ORIVECT|MCALL|MSG|FNORM|SUPA|CUT\w+|A?TRANS|A?ROT|DEF)\b/i;
const DRILL = /^CYCLE8[234]$/;

export const SINUMERIK_PROFILE = Object.freeze({
  id: 'sinumerik-840dsl',
  name: 'SINUMERIK 840D sl',
  machineModelId: 'dmg75-sinumerik-5x',
  rotaryAxes: Object.freeze(['A', 'C']),
});

export function defaultSinumerikModal() {
  return {
    motion: 0, absolute: true, units: 21, plane: 17, feed: 800, rpm: 0,
    spindle: 0, coolant: false, tool: 1, pendingTool: null, d: 1, workSystem: 54, feedUnits: 21,
    a: 0, b: 0, c: 0, tcp: false, orientationMode: 'axes', orientationSystem: 'work',
    programFrame: null, drillCycle: null, exactStop: false, exactCriterion: 601, feedProfile: 'normal', highSpeed: null, pathRounding: null, cutter: 40, cutterMode: 'CUT2D', physicalEdge: 1,
    cycleFrame: { active: false, rotation: [...identityFrame().rotation], translation: [0, 0, 0], record: '' },
    workOffset: 54,
  };
}

function numberAt(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`数值无效：${value}`);
  return parsed;
}

function wordsOf(line, findTool, gs = [], ms = []) {
  const words = {};
  const rest = line.replace(/T\s*=\s*"([^"]+)"/gi, (_match, value) => {
    if (words.T !== undefined) throw new Error('同一程序段的 T 地址重复');
    words.T = findTool(value);
    return '';
  }).replace(DIRECTION_WORD, (_match, address, value) => {
    const key = address.toUpperCase();
    if (words[key] !== undefined) throw new Error(`${key} 刀轴分量重复`);
    words[key] = numberAt(value);
    return ' ';
  }).replace(CENTER_WORD, (_match, address, mode, value) => {
    const key = address.toUpperCase();
    if (words[key] !== undefined) throw new Error(`同一程序段的 ${key} 地址重复`);
    words[key] = numberAt(value);
    if (mode.toUpperCase() === 'AC') (words.absoluteCenters ??= []).push(key);
    return ' ';
  }).replace(ARC_WORD, (_match, address, value) => {
    const key = address.toUpperCase();
    if (words[key] !== undefined) throw new Error(`同一程序段的 ${key} 地址重复`);
    words[key] = numberAt(value);
    return ' ';
  }).replace(PATH_DISTANCE_WORD, (_match, address, value) => {
    const key = address.toUpperCase();
    if (words[key] !== undefined) throw new Error(`同一程序段的 ${key} 地址重复`);
    words[key] = numberAt(value);
    return ' ';
  });
  const remainder = rest.replace(WORD, (_match, key, number) => {
    const address = key.toUpperCase();
    if (!'NGMXYZABCDFSTOIJK'.includes(address)) throw new Error(`五轴预览未实现地址 ${address}`);
    const value = numberAt(number);
    if (address === 'G') gs.push(value);
    else if (address === 'M') {
      if (!Number.isSafeInteger(value)) throw new Error(`M 功能号必须是整数，收到 M${number}`);
      ms.push(value);
    } else if (words[address] !== undefined) throw new Error(`同一程序段的 ${address} 地址重复`);
    words[address] = value;
    return '';
  }).trim();
  if (remainder) throw new Error(`五轴预览未实现指令：${remainder}`);
  return words;
}

function validateGCodeGroups(gs) {
  const groups = [
    { label: '运动方式', codes: [0, 1, 2, 3] },
    { label: '工作平面', codes: [17, 18, 19] },
    { label: '绝对/增量方式', codes: [90, 91] },
    { label: '长度单位', codes: [20, 21, 70, 71, 700, 710], value: code => [20, 70, 700].includes(code) ? 'inch' : 'mm' },
    { label: '工件坐标系', codes: [54, 55, 56, 57] },
    { label: '刀具半径补偿', codes: [40, 41, 42] },
    { label: '精确停/连续路径方式', codes: [60, 64, 641] },
    { label: '精确停止条件', codes: [601, 602, 603] },
  ];
  for (const group of groups) {
    const configured = gs.filter(code => group.codes.includes(code));
    const modes = new Set(configured.map(code => group.value ? group.value(code) : code));
    if (modes.size > 1) throw new Error(`同一程序段包含互相冲突的${group.label} G 代码`);
  }
}

function scanCall(line, start, openIndex) {
  let depth = 0, quoted = false;
  for (let index = openIndex; index < line.length; index++) {
    const char = line[index];
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return { end: index + 1, body: line.slice(openIndex + 1, index) };
  }
  throw new Error(`第 ${start + 1} 列：括号没有闭合`);
}

function extractTransformCommands(line) {
  const commands = [];
  let output = '', depth = 0, quoted = false;
  for (let index = 0; index < line.length;) {
    const match = depth === 0 && !quoted && line.slice(index).match(COMMAND);
    if (match && (index === 0 || !/[A-Z0-9_]/i.test(line[index - 1]))) {
      const name = match[0].toUpperCase(), end = index + match[0].length;
      const opening = /^\s*\(/.exec(line.slice(end));
      const requiresArgs = name.startsWith('CYCLE') || name === 'MSG';
      if (requiresArgs && !opening) throw new Error(`${name} 需要括号`);
      const call = opening && (requiresArgs || name === 'TRAORI')
        ? scanCall(line, index, end + opening[0].length - 1) : null;
      commands.push({ name, args: call && call.body.trim() ? splitNcArguments(call.body) : [] });
      output += ' ';
      index = call?.end ?? end;
      continue;
    }
    const char = line[index++];
    output += char;
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === '(') depth++;
    else if (!quoted && char === ')') depth = Math.max(0, depth - 1);
  }
  return { line: output, commands };
}

function cycleNumber(args, index, fallback, scope) {
  const value = args[index];
  if (value === undefined || value === '') return fallback;
  return numericValue(value, scope);
}

function parseCycle800(args, currentFrame, factor, scope) {
  if (!args.length || (args.length === 1 && !args[0])) {
    return { active: false, frame: identityFrame(), record: '', direction: 0 };
  }
  if (args.length > 16) throw new Error('CYCLE800 最多接受 16 个参数');
  const defaults = [0, null, 0, 57, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, 0, 0];
  const recordArgument = args[1] || '""';
  if (!/^"[^"\r\n]*"$/.test(recordArgument)) throw new Error('CYCLE800 第 2 个参数必须是带引号的轴组名');
  const record = recordArgument.slice(1, -1);
  const numbers = defaults.map((fallback, index) => fallback === null ? null : cycleNumber(args, index, fallback, scope));
  const retract = numbers[0], setMode = numbers[2], mode = numbers[3];
  const direction = numbers[13], incrementalRetract = numbers[14], displayMode = numbers[15];
  if (retract !== 0 || incrementalRetract !== 0) throw new Error('CYCLE800 退刀路径未配置；请先编程退到安全位置，再使用 FR=0');
  if (displayMode !== 0) throw new Error('CYCLE800 的 DMODE 非零模式未配置');
  if (record === '0') return { active: false, frame: identityFrame(), record, direction: 0 };
  if (record) throw new Error(`CYCLE800 轴组 "${record}" 未配置；当前总装使用空轴组名`);
  if (![0, -1, 1].includes(direction)) throw new Error('CYCLE800 仅支持 DIR=-1、0 或 1');
  if (!Number.isInteger(mode) || mode < 1 || mode > 64) throw new Error('CYCLE800 此旋转模式未配置；请使用轴序模式或空间角模式 64');
  if (![0, 1].includes(setMode)) throw new Error('CYCLE800 仅支持 ST=0 或 1；退刀与刀尖跟随选项需要机床数据');
  const orderCodes = [mode & 3, (mode >> 2) & 3, (mode >> 4) & 3];
  const order = mode === 64 ? ['Z', 'Y', 'X'] : orderCodes.map(code => ['','X','Y','Z'][code]);
  if (order.some(axis => !axis) || new Set(order).size !== 3) throw new Error('CYCLE800 MODE 的旋转轴次序无效');
  if (mode === 64 && numbers[9] !== 0) throw new Error('CYCLE800 空间角模式只接受前两个旋转角');
  const rotation = rotationForEuler(numbers.slice(7, 10), order);
  const rotatedPost = applyRotation(rotation, numbers.slice(10, 13).map(value => value * factor));
  const translation = numbers.slice(4, 7).map((value, index) => value * factor + rotatedPost[index]);
  const frame = { rotation, translation };
  return { active: true, frame: setMode === 1 ? composeFrames(currentFrame, frame) : frame, record, direction };
}

function programmableFrame(name, axisWords, current, factor) {
  const xyz = ['X', 'Y', 'Z'];
  if (Object.keys(axisWords).some(word => word !== 'N' && !xyz.includes(word))) throw new Error(`${name} 仅支持程序框架的 X/Y/Z 参数`);
  const base = identityFrame();
  const values = xyz.map(axis => axisWords[axis] || 0);
  if (name.endsWith('ROT')) base.rotation = rotationForEuler(values, xyz);
  else base.translation = values.map(value => value * factor);
  return name.startsWith('A') ? composeFrames(current || identityFrame(), base) : base;
}

function distance(left, right) {
  return Math.hypot(...left.map((value, index) => value - right[index]));
}

function angularDistance(left, right) {
  return Math.abs(right - left);
}

function openingAngleArc(start, target, words, offsets, plane, clockwise, factor) {
  const [a, b, c, ca, cb] = arcPlaneAxes(plane);
  const hasCenter = words[ca] !== undefined || words[cb] !== undefined;
  const hasEndpoint = words['XYZ'[a]] !== undefined || words['XYZ'[b]] !== undefined;
  if (!(words.AR > 0 && words.AR < 360)) throw new Error('张角 AR 必须大于 0° 且小于 360°，整圆请用 I/J/K');
  if (hasCenter === hasEndpoint || words.CR !== undefined) throw new Error('张角 AR 需要指定平面终点或圆心，两种写法不能混用，也不能同时指定 CR');
  if (words['IJK'[c]] !== undefined || target[c] !== start[c] || words.TURN !== undefined) {
    throw new Error('当前 AR 张角支持所选平面内的圆弧，螺旋请使用 I/J/K 及法向终点');
  }
  const sweep = (clockwise ? -1 : 1) * words.AR * Math.PI / 180;
  const end = [...target];
  let center;
  if (hasCenter) {
    center = [start[a] + (offsets[ca] || 0) * factor, start[b] + (offsets[cb] || 0) * factor];
    const x = start[a] - center[0], y = start[b] - center[1];
    end[a] = center[0] + x * Math.cos(sweep) - y * Math.sin(sweep);
    end[b] = center[1] + x * Math.sin(sweep) + y * Math.cos(sweep);
  } else {
    const dx = end[a] - start[a], dy = end[b] - start[b];
    if (Math.hypot(dx, dy) < 1e-7) throw new Error('张角 AR 需要不同的起点与终点');
    // 圆心位于弦中垂线上。张角超过 180° 时，余切变号，圆心自然换侧。
    const offset = 0.5 / Math.tan(sweep / 2);
    center = [start[a] + dx / 2 - dy * offset, start[b] + dy / 2 + dx * offset];
  }
  const radius = Math.hypot(start[a] - center[0], start[b] - center[1]);
  if (!(radius >= 1e-7) || !end.every(Number.isFinite)) throw new Error('张角 AR 的圆心或半径无效');
  return { a, b, c, center, end, radius, angle: Math.atan2(start[b] - center[1], start[a] - center[0]), sweep };
}

function programmedArc(start, end, words, plane, clockwise, factor) {
  const turns = words.TURN ?? 0;
  if (!Number.isInteger(turns) || turns < 0 || turns > 999) throw new Error('TURN 附加整圈数必须为 0–999 的整数');
  const offsets = { ...words, R: words.CR };
  for (const center of words.absoluteCenters || []) offsets[center] -= start['IJK'.indexOf(center)] / factor;
  const arc = words.AR === undefined ? arcGeometry(start, end, offsets, plane, clockwise, factor, 'mill', 'CR')
    : openingAngleArc(start, end, words, offsets, plane, clockwise, factor);
  if (words['IJK'[arc.c]] !== undefined) throw new Error('圆心只能使用所选工作平面的 I/J/K 分量');
  const lift = end[arc.c] - start[arc.c];
  if (words.CR !== undefined && (lift !== 0 || turns)) throw new Error('螺旋和附加整圈当前仅支持用 I/J/K 定义圆心');
  if (!Number.isFinite(arc.radius) || Math.abs(Math.hypot(arc.end[arc.a] - arc.center[0], arc.end[arc.b] - arc.center[1]) - arc.radius) > .01) {
    throw new Error('圆弧起终点半径差超过仿真容差 0.01 mm');
  }
  if (words.CR < 0 && Math.abs(arc.sweep) <= Math.PI) throw new Error('CR 为负时圆弧角必须大于 180°，半圆请用正半径');
  if (words.CR !== undefined && Math.hypot(end[arc.a] - start[arc.a], end[arc.b] - start[arc.b]) >
      2 * Math.abs(words.CR * factor) * (1 + Number.EPSILON * 4)) throw new Error('圆弧 CR 半径小于弦长的一半');
  // 按弦高和圆心角限制离散误差。小弧段也保留准确的解析弧长计时。
  const angleStep = Math.min(Math.PI / 90, 4 * Math.asin(Math.sqrt(Math.min(1, .01 / (2 * arc.radius)))));
  // 第三轴与总转角同步运动。TURN 的整圈加在当前段的基本圆弧上，只在本段生效。
  const sweep = arc.sweep + Math.sign(arc.sweep) * turns * 2 * Math.PI;
  const samples = Math.max(1, Math.ceil(Math.abs(sweep) / angleStep));
  const capacity = turns > 0 ? 200000 : 20000;
  if (!Number.isSafeInteger(samples) || samples > capacity) throw new Error('单段圆弧超过仿真采样容量，请核对半径或将圆弧分段');
  return { ...arc, sweep, lift, samples };
}

function setPathEndpoint(point, previous, actual, stockHeight, block, kinematics) {
  const segment = point.workSegment;
  point.p = segment ? kinematics.machineTipFromPartTip(actual, point.rotary, stockHeight) : [...actual];
  point.machine.splice(0, 3, ...point.p);
  let length = distance(previous.p, point.p);
  if (segment) {
    const start = kinematics.partTipFromMachineTip(previous.p, previous.rotary, stockHeight);
    point.tipInPart = actual;
    point.workSegment = { ...segment, start, end: actual };
    if (!point.rapid) length = distance(start, actual);
  }
  block.start = [...previous.p];
  point.duration = Math.max(.001, length * 60 / (point.rapid ? 6000 : point.feed),
    segment ? distance(previous.p, point.p) / 100 : 0,
    ...['A', 'B', 'C'].map(axis => Math.abs(point.rotary[axis] - previous.rotary[axis]) / 30));
}

function applyCutterPath(records, points, blocks, stockHeight, kinematics) {
  const last = records.at(-1);
  const { direction, radius } = records[0];
  const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = vector => vector.map(value => value / Math.hypot(...vector));
  const u = unit(cross(Math.abs(direction[2]) > .9 ? [0, 1, 0] : [0, 0, 1], direction));
  const v = cross(direction, u);
  const plane = p => [dot(p, u), dot(p, v)];
  const shapes = records.map(record => {
    const a = plane(record.start), b = plane(record.end);
    const length = distance(a, b);
    if (length < 1e-8) return null;
    const shift = [-(b[1] - a[1]) * radius / length, (b[0] - a[0]) * radius / length];
    return { start: a.map((value, i) => value + shift[i]), end: b.map((value, i) => value + shift[i]) };
  });
  const next = new Array(records.length);
  let following = null;
  for (let i = records.length - 1; i >= 0; i--) {
    next[i] = following;
    if (shapes[i]) following = shapes[i];
  }
  if (!following) throw new Error('启用刀补后没有可补偿的轮廓移动');
  let previous = null, nextIndex = records[0].index;
  let preceding = points[nextIndex - 1] || { p: blocks[points[nextIndex].block].start, rotary: points[nextIndex].rotary };
  const carry = point => {
    blocks[point.block].start = [...preceding.p];
    point.p = [...preceding.p];
    point.machine.splice(0, 3, ...preceding.p);
    preceding = point;
  };
  for (let i = 0; i < records.length; i++) {
    const record = records[i], end = plane(record.end), left = shapes[i] || previous, right = next[i];
    const xy = left && right ? intersectOffsets(left, right, end) : left?.end || right?.start;
    if (!xy || distance(end, xy) > Math.max(.01, Math.abs(radius)) * 30) throw new Error('刀补轮廓无法相交，请检查尖角和进退刀');
    const actual = record.end.map((value, axis) => value + u[axis] * (xy[0] - end[0]) + v[axis] * (xy[1] - end[1]));
    while (nextIndex < record.index) carry(points[nextIndex++]);
    const point = points[nextIndex++];
    setPathEndpoint(point, preceding, actual, stockHeight, blocks[point.block], kinematics);
    preceding = point;
    if (shapes[i]) previous = shapes[i];
  }
  // 补偿结束的第一条运动从实际刀尖出发；空状态段不能引入一次虚假的横移。
  for (let i = last.index + 1; i < points.length; i++) {
    const p = points[i];
    if (p.workSegment || p.programPosition || p.machineCoordinates) {
      setPathEndpoint(p, preceding, p.workSegment?.end || p.p, stockHeight, blocks[p.block], kinematics);
      break;
    }
    if (p.toolChange || distance(p.p, last.nominalTip) > 1e-8 || p.modal.d !== preceding.modal.d) {
      throw new Error('G40 后请先编写退出刀补的运动，再换刀或切换刀沿');
    }
    carry(p);
  }
}

function applyContinuousPath(points, blocks, stockHeight, kinematics) {
  let changed = false;
  let previousNominal;
  for (let i = 1; i + 1 < points.length; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1];
    const p = !!a.workSegment === !!b.workSegment && previousNominal
      ? previousNominal : b.workSegment?.start || a.p;
    const q = b.workSegment?.end || b.p, r = c.workSegment?.end || c.p;
    previousNominal = q;
    const setting = b.modal?.pathRounding;
    if (!(setting?.tolerance > 0) || c.modal?.pathRounding !== setting || b.exactStop || c.exactStop ||
        b.rapid || c.rapid || ((b.noCut || c.noCut) && !setting.allowNoCut) || !b.programPosition || !c.programPosition ||
        b.modal.cutter !== 40 || c.modal.cutter !== 40 || a.modal?.cutter !== 40 ||
        b.toolGeometry !== c.toolGeometry || !!b.workSegment !== !!c.workSegment ||
        blocks[b.block].events.length || blocks[c.block].events.length ||
        (!setting.allowRotary && ['A', 'B', 'C'].some(axis => a.rotary[axis] !== b.rotary[axis] || b.rotary[axis] !== c.rotary[axis]))) continue;
    const incoming = distance(p, q), outgoing = distance(q, r);
    if (incoming < 1e-6 || outgoing < 1e-6) continue;
    const u = p.map((value, axis) => (value - q[axis]) / incoming);
    const v = r.map((value, axis) => (value - q[axis]) / outgoing);
    const turn = u.reduce((sum, value, axis) => sum + value * v[axis], 0);
    if (turn < -.9999 || turn > .98) continue;
    // 两相邻线段共用新端点。每个端点的偏移量不超过公差，线段内部也受同一界限约束。
    const shift = Math.min(setting.tolerance, incoming / 4, outgoing / 4);
    const joined = q.map((value, axis) => value + (u[axis] + v[axis]) * shift / 2);
    setPathEndpoint(b, a, joined, stockHeight, blocks[b.block], kinematics);
    setPathEndpoint(c, b, r, stockHeight, blocks[c.block], kinematics);
    changed = true;
  }
  return changed;
}

function* interpretSinumerikBlocks(text, options) {
  const defaults = defaultSinumerikModal();
  const modal = { ...defaults, ...(options.modal || {}), cycleFrame: { ...defaults.cycleFrame, ...options.modal?.cycleFrame } };
  const kinematics = options.machineKinematics || DMG75_SIMULATION_KINEMATICS;
  const kinematicsMethods = ['machineTipFromPartTip', 'partTipFromMachineTip', 'rotaryForToolDirection',
    'toolAxisFromRotary', 'toolDirectionInPart'];
  const missingKinematicsMethods = kinematicsMethods.filter(name => typeof kinematics?.[name] !== 'function');
  const rotaryAxes = options.rotaryAxes ?? kinematics.rotaryAxes ?? SINUMERIK_PROFILE.rotaryAxes;
  const machineModelId = options.machineModelId || kinematics.modelId || SINUMERIK_PROFILE.machineModelId;
  const toolTableSize = Number.isInteger(options.toolTableSize) ? options.toolTableSize : 32;
  const stockHeight = Number.isFinite(options.stockHeight) ? options.stockHeight : 30;
  const start = Array.isArray(options.start) ? options.start.slice(0, 3) : [0, 0, 50];
  const current = [...start];
  const rotary = { A: Number(modal.a) || 0, B: Number(modal.b) || 0, C: Number(modal.c) || 0 };
  const lines = String(text || '').split(/\r?\n/);
  const continuousC = lines.slice(0, 8).some(line => line.trim() === CONTINUOUS_C_HEADER);
  const points = [], blocks = [], diagnostics = [];
  const cutterPaths = [];
  let cutterPath = null, usedContinuousPath = false, usedExactStop = false;
  let activeTool = modal.tool, pendingTool = modal.pendingTool, serial = 0, sourceLine = 0, totalSeconds = 0;
  const offsets = options.workOffsets || {};
  const scope = createNumericScope(options.numericVariables);
  const toolTable = options.tools || {};
  const findTool = value => {
    const matches = Object.entries(toolTable).filter(([, tool]) => tool?.name === value);
    if (matches.length > 1) throw new Error(`刀具名称 "${value}" 重复，请在刀具管理使用唯一名称`);
    const number = matches[0]?.[0];
    if (!number) throw new Error(`没有配置刀具名称 "${value}"，请先在刀具管理登记`);
    return Number(number);
  };
  const transformed = () => !!modal.tcp || !!modal.cycleFrame.active;
  const workOffset = () => [0, 1, 2].map(index => Number(offsets[modal.workSystem]?.[index]) || 0);
  const segmentFrame = () => {
    const base = modal.cycleFrame.active ? modal.cycleFrame : identityFrame();
    const frame = modal.programFrame ? composeFrames(base, modal.programFrame) : base;
    const offset = workOffset();
    return { rotation: frame.rotation, translation: frame.translation.map((value, index) => value + offset[index]) };
  };
  const tools = new Map();
  const toolGeometry = (number, edge = modal.d, physicalEdge = modal.physicalEdge) => {
    const key = `${number}:${edge || `0:${physicalEdge}`}`;
    if (!tools.has(key)) {
      const base = toolTable[number] || {};
      const selected = base.edges?.[edge || physicalEdge];
      if (edge > 1 && !selected) throw new Error(`T${number} 未配置刀沿 D${edge}，请先在刀具管理中填写`);
      const tool = selected ? { ...base, ...selected } : base;
      const radius = Number(tool.radius) || 0;
      const physicalLength = Number(tool.physicalLength) || 0;
      // 一个刀号共享同一份编译快照，大程序回放时不逐点复制，也不依赖当前在位刀具。
      tools.set(key, Object.freeze({
        shape: tool.shape || (number === 2 ? 'ball' : 'flat'),
        radius, compensationRadius: edge ? radius + (Number(tool.radiusWear) || 0) : 0,
        cornerRadius: Number(tool.cornerRadius) || 0,
        ballRadius: Number(tool.ballRadius) || 0,
        taperAngle: Number.isFinite(Number(tool.taperAngle)) ? Number(tool.taperAngle) : 3,
        cuttingLength: Number(tool.cuttingLength) || 35,
        ...(base.assembly != null ? { assembly: Object.freeze({ ...base.assembly }) } : {}),
        physicalLength, compensationLength: edge ? Number(tool.length ?? physicalLength) + (Number(tool.lengthWear) || 0) : 0,
        cuttingEnabled: tool.cuttingEnabled !== false,
      }));
    }
    return tools.get(key);
  };
  const correction = geometry => geometry.compensationLength - geometry.physicalLength;
  if (options.start) points.push({ p: [...current], rotary: { ...rotary }, machine: [...current, rotary.A, rotary.C],
    tool: activeTool, line: 0, block: -1, duration: 0, rapid: true, anchor: true, noCut: true });
  const emit = (line, raw, target, targetRotary, rapid, toolChange = null, events = [], attributes = {}) => {
    if (attributes.exactStop) usedExactStop = true;
    const machineDistance = distance(current, target);
    const linear = attributes.segment && !rapid ? distance(attributes.segment.start, attributes.segment.end) : machineDistance;
    const angular = Math.max(
      angularDistance(rotary.A, targetRotary.A),
      angularDistance(rotary.B, targetRotary.B),
      angularDistance(rotary.C, targetRotary.C),
    );
    const rate = rapid ? 6000 : Math.max(.001, Number(attributes.feed ?? modal.feed) || 800);
    const movingTime = Math.max(.001, linear / rate * 60, attributes.segment ? machineDistance / 100 : 0, angular / 30);
    const duration = attributes.dwell ?? attributes.motionDuration ?? movingTime;
    totalSeconds += duration;
    const block = { id: serial++, line, code: raw, start: [...current], events: [...events], tool: activeTool };
    if (toolChange) block.toolChange = toolChange;
    blocks.push(block);
    const geometry = toolGeometry(activeTool);
    points.push({ p: [...target], machine: [...target, targetRotary.A, targetRotary.C],
      programmed: [...(attributes.programmed || target)],
      ...(attributes.programPosition ? { programPosition: [...attributes.programPosition] } : {}),
      ...(attributes.tipInPart ? { tipInPart: [...attributes.tipInPart] } : {}),
      ...(attributes.segment ? { workSegment: attributes.segment } : {}),
      rotary: { ...targetRotary }, toolAxis: kinematics.toolAxisFromRotary(targetRotary), line, block: block.id,
      rapid, duration, blockEnd: attributes.blockEnd ?? true, feed: attributes.feed ?? modal.feed, rpm: attributes.rpm ?? modal.rpm,
      spindle: attributes.spindle ?? modal.spindle, coolant: modal.coolant,
      tool: activeTool, toolRadius: geometry.radius, toolShape: geometry.shape, toolLength: geometry.physicalLength, toolGeometry: geometry,
      modal: { ...modal, a: targetRotary.A, b: targetRotary.B, c: targetRotary.C, tool: activeTool, rotary: { ...targetRotary } },
      ...(attributes.dwell !== undefined ? { dwell: true } : {}),
      ...(attributes.exactStop ? { exactStop: true } : {}),
      ...(attributes.machineCoordinates ? { machineCoordinates: true } : {}),
      ...(attributes.synchronizedSpindle ? { synchronizedSpindle: true } : {}),
      ...(toolChange ? { toolChange } : {}), noCut: !geometry.cuttingEnabled || (attributes.noCut ?? (rapid || !modal.spindle)) });
    current.splice(0, 3, ...target);
    Object.assign(rotary, targetRotary);
  };

  try {
    if (!Array.isArray(rotaryAxes) || rotaryAxes.some(axis => !['A', 'B', 'C'].includes(axis))) {
      throw new Error('机床运动学配置的回转轴列表无效');
    }
    if (missingKinematicsMethods.length) {
      throw new Error(`机床运动学配置缺少函数：${missingKinematicsMethods.join(', ')}`);
    }
    if (points[0]?.anchor) points[0].toolLength = toolGeometry(activeTool).physicalLength;
    for (let index = 0; index < lines.length; index++) {
      // 按源行切分，连续的空行、注释和跳过段也会让出主线程。
      if (index > 0 && index % LINES_PER_SLICE === 0) yield;
      sourceLine = index + 1;
      const raw = lines[index];
      let code = raw.trim();
      if (code.startsWith('/')) { if (options.blockSkip) continue; code = code.slice(1).trim(); }
      if (!code || /^\s*(?:N\d+\s*)?;/.test(code)) continue;
      if (/[;(="]/.test(code) || SPECIAL_WORD.test(code)) code = stripNcComment(code);
      const body = code.replace(/^N\d+\s*/i, '');
      if ((/^DEF\b/i.test(body) || /^\$?[A-Z_][A-Z0-9_]*(?:\s*\[[^\]]+\])*\s*=/i.test(body)) && takeStatement(code, scope)) continue;
      if (code.includes('=')) code = expandNumericAddresses(code, scope);
      const frameCommand = body.match(FRAME_GROUP)?.[0]?.toUpperCase();
      if (frameCommand) {
        if (modal.cutter !== 40) throw new Error('改变程序坐标框架前请先用 G40 退出刀补');
        const fields = code.replace(FRAME_GROUP, '').replace(/^(N\d+\s+)(?:A?TRANS|A?ROT)\b/i, '$1');
        const factor = modal.units === 20 ? 25.4 : 1;
        modal.programFrame = programmableFrame(frameCommand, wordsOf(fields, findTool), modal.programFrame, factor);
        emit(index, raw, current, rotary, true, null, [], { noCut: true });
        continue;
      }
      const transformSyntax = SPECIAL_WORD.test(code)
        ? extractTransformCommands(code) : { line: code, commands: [] };
      code = transformSyntax.line.trim();
      if (!code && !transformSyntax.commands.length) continue;
      if (code === '%' || /^%_N_\w+_MPF$/i.test(code)) continue;
      const linear = LINEAR_XYZAC.exec(code);
      let gs, ms, words;
      if (linear) {
        gs = LINEAR_G_CODES[Number(linear[1])];
        ms = NO_M_CODES;
        words = { X: Number(linear[2]), Y: Number(linear[3]), Z: Number(linear[4]),
          A: Number(linear[5]), C: Number(linear[6]), F: linear[7] === undefined ? undefined : Number(linear[7]) };
      } else {
        gs = []; ms = []; words = wordsOf(code, findTool, gs, ms);
      }
      const cycle = transformSyntax.commands.find(command => command.name === 'CYCLE800');
      const commands = transformSyntax.commands;
      const supa = commands.some(command => command.name === 'SUPA');
      const mcall = commands.some(command => command.name === 'MCALL');
      const drill = commands.find(command => DRILL.test(command.name));
      const standalone = !gs.length && !ms.length && Object.keys(words).every(key => key === 'N');
      const drillSpec = drill ? { name: drill.name, args: drill.args.map(value => value ? numericValue(value, scope) : undefined) } : null;
      if ((mcall || drill) && (!standalone || commands.length !== Number(mcall) + Number(!!drill))) {
        throw new Error('MCALL 或钻削循环请单独写在程序段中');
      }
      if (gs.includes(4)) {
        if (gs.length !== 1 || ms.length || transformSyntax.commands.length ||
            Object.keys(words).some(key => !['G', 'N', 'F', 'S'].includes(key)) ||
            (words.F === undefined) === (words.S === undefined) || !((words.F ?? words.S) > 0)) {
          throw new Error('停留请单独编写 G4 F秒数 或 G4 S主轴转数，且数值必须大于零');
        }
        if (words.S !== undefined && (!(modal.rpm > 0) || !modal.spindle)) {
          throw new Error('G4 S 按主轴转数停留，请先设定正转速并用 M3 或 M4 启动主轴');
        }
        // 停留段的 S 表示转数，F 表示秒，均不改变后续段原有的转速和进给。
        const dwell = words.F ?? (words.S / modal.rpm * 60);
        if (!(dwell > 0 && Number.isFinite(dwell))) throw new Error('停留时间换算超出范围');
        emit(index, raw, current, rotary, false, null, [], {
          noCut: true, dwell, synchronizedSpindle: words.S !== undefined,
        });
        continue;
      }
      if (gs.length > 1) validateGCodeGroups(gs);
      if (cycle && (transformSyntax.commands.length !== 1 || ms.length || gs.length || Object.keys(words).some(key => key !== 'N')))
        throw new Error('CYCLE800 请单独成段');
      const previousWorkSystem = modal.workSystem;
      const previousCutter = modal.cutter;
      for (const g of gs) {
        if ([20, 21, 700, 710].includes(g)) modal.feedUnits = [20, 700].includes(g) ? 20 : 21;
        if ([20, 70, 700].includes(g)) modal.units = 20;
        else if ([21, 71, 710].includes(g)) modal.units = 21;
        else if (g >= 54 && g <= 57 && Number.isInteger(g)) modal.workSystem = modal.workOffset = g;
        else if ([17, 18, 19].includes(g)) modal.plane = g;
        else if ([40, 41, 42].includes(g)) modal.cutter = g;
        else if (g === 60) { modal.exactStop = true; modal.pathRounding = null; }
        else if (g === 64) { modal.exactStop = false; modal.pathRounding = modal.highSpeed?.tolerance > 0 ? modal.highSpeed : null; }
        else if (g === 641) modal.exactStop = false;
        else if ([601, 602, 603].includes(g)) modal.exactCriterion = g;
        else if (![0, 1, 2, 3, 9, 90, 91, 94, 641].includes(g)) throw new Error(`五轴预览未实现 G${g}`);
      }
      if (modal.plane !== 17 && (modal.cutter !== 40 || drill || modal.drillCycle)) {
        throw new Error('当前钻削循环和半径刀补按 G17 平面实现，请先检查工作平面');
      }
      const factor = modal.units === 20 ? 25.4 : 1;
      if (words.ADISPOS !== undefined) throw new Error('ADISPOS 用于 G0 过渡；当前仿真尚未实现快速路径平滑');
      if (words.ADIS !== undefined && !gs.includes(641)) throw new Error('ADIS 当前仅支持与 G641 写在同一程序段');
      if (gs.includes(641)) {
        const distance = (words.ADIS ?? 0) * factor;
        if (distance < 0) throw new Error('G641 ADIS 距离必须大于或等于零');
        modal.pathRounding = { tolerance: distance, mode: 'G641', allowNoCut: true, allowRotary: true };
        if (distance > 0) {
          usedContinuousPath = true;
          diagnostics.push({ line: index, code: 'G641_SIMULATION_SUBSET',
            message: `G641 ADIS=${distance} mm 已按距离上限平滑进给轮廓；仿真用折线过渡近似，不代表 840D NCK 动态轨迹。` });
        }
      }
      if (modal.cutter === 40) cutterPath = null;
      else if (previousCutter !== 40 && previousCutter !== modal.cutter) throw new Error('更改 G41/G42 前请先用 G40 退出刀补');
      if (cutterPath && (previousWorkSystem !== modal.workSystem || cycle || commands.some(c => c.name === 'TRAORI' || c.name === 'TRAFOOF'))) {
        throw new Error('改变工件坐标系或变换前请先用 G40 退出刀补');
      }
      if (mcall) {
        modal.drillCycle = drillSpec;
        emit(index, raw, current, rotary, true, null, [], { noCut: true });
        continue;
      }
      if (gs.includes(90)) modal.absolute = true;
      if (gs.includes(91)) modal.absolute = false;
      const motion = gs.find(value => [0, 1, 2, 3].includes(value));
      if (motion !== undefined) modal.motion = motion;
      if (words.F !== undefined) { if (words.F <= 0) throw new Error('进给 F 必须大于零'); modal.feed = words.F * (modal.feedUnits === 20 ? 25.4 : 1); }
      if (words.S !== undefined) { if (words.S < 0) throw new Error('主轴 S 不能为负'); modal.rpm = words.S; }
      const events = [];
      let toolChange = null;
      let stateChanged = transformed() && previousWorkSystem !== modal.workSystem || previousCutter !== modal.cutter ||
        gs.some(g => [9, 60, 64, 641, 601, 602, 603].includes(g));
      for (const command of transformSyntax.commands) {
        if (command.name === 'TRAORI') {
          if (command.args.length > 1 || (command.args[0] && numericValue(command.args[0], scope) !== 1))
            throw new Error('TRAORI 仅支持已配置的参数组 1');
          if (modal.cycleFrame.active) throw new Error('请先用 CYCLE800() 取消倾斜平面，再启用 TRAORI');
          if (!modal.tcp) {
            modal.tcp = true;
            stateChanged = true;
          }
        } else if (command.name === 'TRAFOOF') {
          if (modal.tcp) {
            modal.tcp = false;
            stateChanged = true;
          }
        } else if (command.name === 'ORIWKS') {
          if (modal.orientationSystem !== 'work') { modal.orientationSystem = 'work'; stateChanged = true; }
        } else if (command.name === 'ORIAXES' || command.name === 'ORIVECT') {
          const mode = command.name === 'ORIVECT' ? 'vector' : 'axes';
          if (modal.orientationMode !== mode) { modal.orientationMode = mode; stateChanged = true; }
        } else if (command.name === 'MSG') {
          if (command.args.length > 1 || command.args.length && !/^"[^"\r\n]*"$/.test(command.args[0])) throw new Error('MSG 需要一段带引号的消息，或用 MSG() 清除');
          events.push({ type: 'message', value: command.args[0]?.slice(1, -1) || '' });
        } else if (command.name === 'FNORM') {
          modal.feedProfile = 'normal';
          stateChanged = true;
        } else if (command.name === 'CYCLE832') {
          if (!standalone || commands.length !== 1 || command.args.length > 3) throw new Error('CYCLE832 请单独成段，最多接受三个参数');
          const [tolerance = 0, mode = 0, third = 0] = command.args.map(v => v ? numericValue(v, scope) : undefined);
          const topology = mode % 10, explicitOrientation = mode >= 10;
          if (tolerance < 0 || !Number.isInteger(mode) || mode < 0 || mode > 14 || topology > 4 || (explicitOrientation ? !(third > 0 && third <= 180) : ![0, 1].includes(third))) {
            throw new Error('CYCLE832 当前支持非负轮廓公差、0–4/10–14 模式；第三参数请按模式填写');
          }
          if (topology === 0 && tolerance > 0) {
            diagnostics.push({ line: index, code: 'CYCLE832_DESELECTED', message: 'CYCLE832 模式 0 表示取消；非零轮廓公差未生效。需要高速轮廓连续运行时请核对后处理模式。' });
          }
          const restoreExactStop = modal.highSpeed?.restoreExactStop ?? modal.exactStop;
          if (topology > 0 && !(tolerance > 0)) throw new Error('CYCLE832 未配置机床默认公差，请为选定加工模式填写正的轮廓公差');
          modal.highSpeed = topology > 0
            ? { tolerance: tolerance * factor, mode, orientation: explicitOrientation ? third : null, option: explicitOrientation ? null : third, restoreExactStop } : null;
          modal.pathRounding = modal.highSpeed;
          if (modal.highSpeed?.tolerance > 0) usedContinuousPath = true;
          modal.exactStop = modal.highSpeed ? false : restoreExactStop;
          stateChanged = true;
        } else if (command.name.startsWith('CUT')) {
          if (modal.cutter !== 40 && previousCutter !== 40 && modal.cutterMode !== command.name) throw new Error('请先用 G40 取消当前刀补，再更换补偿方式');
          modal.cutterMode = command.name;
          stateChanged = true;
        }
      }
      let cycleTarget = null;
      if (cycle) {
        if (modal.tcp) throw new Error('请先用 TRAFOOF 关闭刀尖跟随，再调用 CYCLE800');
        const parsed = parseCycle800(cycle.args, modal.cycleFrame, factor, scope);
        modal.cycleFrame = { active: parsed.active, rotation: [...parsed.frame.rotation],
          translation: [...parsed.frame.translation], record: parsed.record };
        cycleTarget = { ...rotary };
        if (parsed.active && parsed.direction !== 0) {
          const normal = applyRotation(parsed.frame.rotation, [0, 0, 1]);
          cycleTarget = kinematics.rotaryForToolDirection(normal, rotary, parsed.direction === 1 ? 'positive' : 'negative', options.rotaryLimits);
        }
      }
      if (words.T !== undefined) {
        pendingTool = words.T;
        if (!Number.isInteger(pendingTool) || pendingTool < 1 || pendingTool > toolTableSize) throw new Error(`T 刀号范围 1–${toolTableSize}`);
        modal.pendingTool = pendingTool;
      }
      if (words.D !== undefined && (!Number.isInteger(words.D) || words.D < 0 || words.D > 9999)) throw new Error('刀沿 D 必须是 0–9999 的整数');
      const nextEdge = words.D ?? (ms.includes(6) && pendingTool !== null && pendingTool !== activeTool ? 1 : modal.d);
      if (cutterPath && (nextEdge !== modal.d || ms.includes(6))) throw new Error('换刀或切换刀沿前请先用 G40 退出刀补');
      const previousGeometry = toolGeometry(activeTool);
      if (ms.includes(6)) {
        const nextTool = pendingTool ?? activeTool;
        if (!Number.isInteger(nextTool) || nextTool < 1 || nextTool > toolTableSize) throw new Error(`T 刀号范围 1–${toolTableSize}`);
        if (nextTool !== activeTool) {
          events.push({ type: 'tool', tool: nextTool });
          toolChange = { fromTool: activeTool, toTool: nextTool };
          // 换刀时固定主轴接口。新刀伸出量的增量只改变刀尖的 Z 位置。
          activeTool = nextTool; modal.tool = activeTool;
          modal.spindle = 0; modal.coolant = false;
          events.push({ type: 'spindle', value: 0 }, { type: 'coolant', value: false });
        }
        pendingTool = modal.pendingTool = null;
      }
      const changedEdge = nextEdge !== modal.d;
      if (nextEdge) modal.physicalEdge = nextEdge;
      else if (toolChange) modal.physicalEdge = 1;
      const nextGeometry = toolGeometry(activeTool, nextEdge, modal.physicalEdge);
      if (modal.plane !== 17 && nextGeometry.compensationLength !== 0) {
        throw new Error('G18/G19 下的非零刀长补偿方向需要机床配置；请检查工作平面和 D 刀沿');
      }
      if (changedEdge || toolChange) {
        // 刀沿和换刀都保持主轴接口位置。
        current[2] += previousGeometry.physicalLength - nextGeometry.physicalLength;
        modal.d = nextEdge;
        stateChanged = true;
      }
      for (const m of ms) {
        if ([3, 4, 5].includes(m)) { modal.spindle = m === 5 ? 0 : m === 3 ? 1 : -1; events.push({ type: 'spindle', value: modal.spindle }); }
        else if ([7, 8, 9].includes(m)) { modal.coolant = m !== 9; events.push({ type: 'coolant', value: modal.coolant }); }
        else if ([0, 1].includes(m)) events.push({ type: 'stop', optional: m === 1 });
        else if (m === 30 || m === 2) { events.push({ type: 'end' }); modal.spindle = 0; modal.coolant = false; }
        else if (m !== 6) throw new Error(`五轴预览未实现 M${m}`);
      }
      const hasLinearAxis = ['X', 'Y', 'Z'].some(axis => words[axis] !== undefined);
      const hasRotaryAxis = ['A', 'B', 'C'].some(axis => words[axis] !== undefined);
      const hasDirection = ['A3', 'B3', 'C3'].some(axis => words[axis] !== undefined);
      const arcParameters = ['CR', 'AR', 'I', 'J', 'K', 'TURN'].some(address => words[address] !== undefined);
      const circular = modal.motion === 2 || modal.motion === 3;
      if (arcParameters && !circular) throw new Error('圆心 I/J/K、半径 CR、张角 AR 和附加圈数 TURN 需要 G2 或 G3 圆弧运动');
      const hasAxis = hasLinearAxis || hasRotaryAxis || hasDirection || arcParameters;
      const arcMove = circular && hasAxis;
      if (arcMove && (transformed() || hasRotaryAxis || hasDirection || modal.cutter !== 40 || supa ||
          modal.drillCycle || drill || changedEdge || toolChange || modal.highSpeed ||
          ms.some(code => [0, 1, 2, 6, 30].includes(code)))) {
        throw new Error('圆弧当前需要固定刀轴和刀沿。请检查变换、刀补、模态循环、高速轮廓及同段的换刀、停止或回转指令');
      }
      if (!hasAxis && !events.length && !stateChanged && !cycleTarget && !drillSpec) continue;
      if (hasRotaryAxis && modal.cycleFrame.active) throw new Error('倾斜平面已定位；请先用 CYCLE800() 取消，再单独编程回转轴');
      if (transformed() && toolChange && hasAxis) throw new Error('开启坐标变换时，请将换刀和轴运动分段编写');
      let target = [...current];
      const targetRotary = cycleTarget || { ...rotary };
      if (supa && (transformed() || modal.cutter !== 40 || hasDirection || drillSpec || modal.drillCycle)) {
        throw new Error('执行 SUPA 前请用 TRAFOOF/CYCLE800() 关闭刀尖变换或倾斜平面，用 G40/MCALL 取消刀补和循环');
      }
      const origin = options.machineOrigin;
      if (supa && hasLinearAxis && (!Array.isArray(origin) || origin.length !== 3 || !origin.every(Number.isFinite))) {
        throw new Error('SUPA 需要机床坐标原点，请先在机床坐标设置中填写已核对的 X/Y/Z 基准');
      }
      const frame = supa ? null : segmentFrame();
      const tcpPosition = transformed() && !supa;
      const toolShift = correction(nextGeometry);
      const nominalCurrent = [current[0], current[1], current[2] - toolShift];
      const nominalStart = frame && (hasAxis || drillSpec)
        ? (tcpPosition ? kinematics.partTipFromMachineTip(nominalCurrent, rotary, stockHeight) : nominalCurrent) : null;
      const targetProgram = nominalStart ? inverseFrame(frame, nominalStart) : null;
      for (const [axis, position] of [['X', 0], ['Y', 1], ['Z', 2]]) {
        if (words[axis] === undefined) continue;
        const value = words[axis] * factor;
        if (targetProgram) targetProgram[position] = modal.absolute ? value : targetProgram[position] + value;
        else target[position] = (modal.absolute ? origin[position] + (position === 2 ? toolShift : 0) : target[position]) + value;
      }
      for (const axis of ['A', 'B', 'C']) if (words[axis] !== undefined) {
        if (!rotaryAxes.includes(axis) && Math.abs(words[axis]) > 1e-9) {
          throw new Error(`${axis} 轴未配置在当前机床运动链中`);
        }
        targetRotary[axis] = (modal.absolute ? 0 : targetRotary[axis]) + words[axis];
        // 回转台多圈坐标仅对显式标记的离线仿真轨迹开放。
        if (axis === 'C' && !continuousC && Math.abs(Math.abs(targetRotary.C) - 9999.9999) < 1e-7)
          throw new Error('源程序 C 轴为 ±9999.9999° 截断值；请从原 CAM 重新后处理该工序');
        const limit = axis === 'C' && continuousC ? { min: -36000, max: 36000 } : options.rotaryLimits?.[axis];
        if (limit && (targetRotary[axis] < limit.min || targetRotary[axis] > limit.max)) {
          throw new Error(`${axis} 轴 ${targetRotary[axis]}° 超出显示配置范围 ${limit.min}…${limit.max}°`);
        }
      }
      if (hasDirection) {
        if (!modal.tcp) throw new Error('A3/B3/C3 刀轴向量需要先启用 TRAORI');
        if (hasRotaryAxis) throw new Error('同一程序段不能同时指定 A/C 角和 A3/B3/C3 刀轴向量');
        const direction = applyRotation(frame.rotation, [words.A3 || 0, words.B3 || 0, words.C3 || 0]);
        Object.assign(targetRotary, kinematics.rotaryForToolDirection(direction, rotary, rotary.A < 0 ? 'negative' : 'positive', options.rotaryLimits));
      }
      const attributes = { noCut: !hasAxis || modal.motion === 0 || !modal.spindle || !!toolChange ||
        supa || (continuousC && raw.endsWith(' ;@BO-CNC NO-CUT')), exactStop: hasAxis && (modal.exactStop || gs.includes(9)),
        machineCoordinates: supa && hasAxis };
      const resolvePose = (program, at, data) => {
        const nominal = applyFrame(frame, program);
        const tip = tcpPosition ? kinematics.machineTipFromPartTip(nominal, at, stockHeight) : [...nominal];
        tip[2] += toolShift;
        data.programmed = data.programPosition = program;
        if (tcpPosition) {
          const end = Math.abs(toolShift) < 1e-12 ? nominal : kinematics.partTipFromMachineTip(tip, at, stockHeight);
          data.tipInPart = end;
          data.segment = { start: kinematics.partTipFromMachineTip(current, rotary, stockHeight), end, stockHeight,
            vectorInterpolation: hasDirection && modal.orientationMode === 'vector' };
        }
        return tip;
      };
      const cycleRun = drillSpec || (hasLinearAxis ? modal.drillCycle : null);
      if (arcMove) {
        const startProgram = inverseFrame(frame, nominalStart);
        const arc = programmedArc(startProgram, targetProgram, words, modal.plane, modal.motion === 2, factor);
        const motionDuration = Math.hypot(arc.sweep * arc.radius, arc.lift) / arc.samples * 60 / modal.feed;
        if (!(motionDuration > 0 && Number.isFinite(motionDuration))) throw new Error('圆弧进给时间超出数值范围');
        for (let sample = 1; sample <= arc.samples; sample++) {
          if (sample % LINES_PER_SLICE === 0) yield;
          const last = sample === arc.samples;
          const program = [...arc.end];
          if (!last) {
            const angle = arc.angle + arc.sweep * sample / arc.samples;
            program[arc.a] = arc.center[0] + arc.radius * Math.cos(angle);
            program[arc.b] = arc.center[1] + arc.radius * Math.sin(angle);
            program[arc.c] = startProgram[arc.c] + arc.lift * sample / arc.samples;
          }
          const data = { ...attributes, motionDuration, blockEnd: last, exactStop: last && attributes.exactStop };
          const point = resolvePose(program, rotary, data);
          emit(index, raw, point, rotary, false, null, sample === 1 ? events : [], data);
        }
        continue;
      }
      if (cycleRun) {
        if (!frame || !targetProgram || !modal.absolute || hasRotaryAxis || hasDirection || modal.cutter !== 40 || toolChange || !modal.d)
          throw new Error('钻削循环需要绝对坐标、已选刀沿和固定刀轴；请先完成分度并取消刀补');
        const normal = applyRotation(frame.rotation, [0, 0, 1]);
        const axis = tcpPosition ? kinematics.toolDirectionInPart(rotary) : [0, 0, 1];
        if (distance(normal, axis) > 1e-4) throw new Error('钻削轴与程序平面法向不一致，请先定位刀轴');
        const startProgram = inverseFrame(frame, nominalStart);
        const clearance = ((cycleRun.args[1] ?? 0) + (cycleRun.args[2] ?? 0)) * factor;
        const steps = resolveDrillCycle(cycleRun.name, cycleRun.args, { unitScale: factor, feed: modal.feed,
          rpm: modal.rpm, spindle: modal.spindle, startZ: targetProgram[2] });
        const moves = [];
        if (hasLinearAxis) {
          const travelZ = Math.max(startProgram[2], targetProgram[2], clearance);
          if (travelZ > startProgram[2]) moves.push({ program: [startProgram[0], startProgram[1], travelZ], rapid: true });
          if (travelZ !== targetProgram[2] || distance(startProgram, targetProgram) > 1e-9)
            moves.push({ program: [targetProgram[0], targetProgram[1], travelZ], rapid: true });
          // 循环自身负责从定位高度下到参考面上方，避免低于安全平面横移。
          if (travelZ !== targetProgram[2] && (steps[0]?.z !== clearance || !steps[0]?.rapid))
            moves.push({ program: [targetProgram[0], targetProgram[1], clearance], rapid: true });
        }
        for (const step of steps) moves.push({ ...step, program: [targetProgram[0], targetProgram[1], step.z] });
        for (const [j, move] of moves.entries()) {
          const data = { ...move, noCut: move.noCut || move.rapid || move.dwell !== undefined, blockEnd: j === moves.length - 1 };
          const stepEvents = j === 0 ? [...events] : [];
          if (move.spindle !== undefined) stepEvents.push({ type: 'spindle', value: move.spindle });
          const point = resolvePose(move.program, rotary, data);
          emit(index, raw, point, rotary, move.rapid, null, stepEvents, data);
        }
        if (cycleRun.name === 'CYCLE84') modal.spindle = moves.at(-1).spindle ?? modal.spindle;
        continue;
      }
      if (targetProgram) {
        target = resolvePose(targetProgram, targetRotary, attributes);
      }
      if (modal.cutter !== 40 && hasAxis) {
        if (!hasLinearAxis || hasRotaryAxis || hasDirection || !modal.d || toolChange || changedEdge) {
          throw new Error('当前刀补需要固定刀轴与刀沿；请在 G40 状态下完成换刀和分度');
        }
        if (modal.cutterMode === 'CUT3DFF') throw new Error('CUT3DFF 激活需要面铣表面法向及刀具接触几何；当前只支持该模式在 G40 状态下选择');
        if (modal.cutterMode === 'CUT3DC' && !modal.tcp) throw new Error('CUT3DC 请先启用 TRAORI');
        const direction = modal.cutterMode === 'CUT3DC' ? kinematics.toolDirectionInPart(rotary) : applyRotation(frame.rotation, [0, 0, 1]);
        if (tcpPosition && modal.cutterMode === 'CUT2D' && distance(direction, kinematics.toolDirectionInPart(rotary)) > 1e-4) {
          throw new Error('平面刀补要求刀轴垂直程序平面，请先定位刀轴');
        }
        const radius = (modal.cutter === 41 ? 1 : -1) * nextGeometry.compensationRadius;
        if (!(Math.abs(radius) > 0)) throw new Error('刀补需要已配置的非零刀沿半径');
        if (cutterPath && (cutterPath[0].radius !== radius || cutterPath[0].tcp !== tcpPosition || distance(cutterPath[0].direction, direction) > 1e-7)) {
          throw new Error('改变刀补平面或半径前请先用 G40 退出');
        }
        if (!cutterPath) { cutterPath = []; cutterPaths.push(cutterPath); }
        cutterPath.push({ index: points.length, line: sourceLine, radius, direction, tcp: tcpPosition,
          start: attributes.segment?.start || [...current], end: attributes.segment?.end || target, nominalTip: target });
      }
      emit(index, raw, target, targetRotary, !!cycleTarget || modal.motion === 0, toolChange, events, attributes);
      if (ms.includes(30) || ms.includes(2)) break;
    }
    for (const records of cutterPaths) {
      sourceLine = records[0].line;
      applyCutterPath(records, points, blocks, stockHeight, kinematics);
    }
    const blended = usedContinuousPath && applyContinuousPath(points, blocks, stockHeight, kinematics);
    if (cutterPaths.length || blended || usedExactStop) {
      totalSeconds = 0;
      for (const point of points) {
        if (point.exactStop && point.duration > .001) {
          // 模拟到位等待；等待时间并非机床实测精确停止窗口。
          const settle = point.modal.exactCriterion === 601 ? .03 : point.modal.exactCriterion === 602 ? .015 : 0;
          if (settle) { point.motionSeconds = point.duration; point.duration += settle; }
        }
        totalSeconds += point.duration;
      }
    }
    modal.tool = activeTool;
    modal.pendingTool = pendingTool;
    Object.assign(modal, { a: rotary.A, b: rotary.B, c: rotary.C });
    return { points, blocks, issue: null, diagnostics, modal, controllerProfile: options.controllerProfile || SINUMERIK_PROFILE.id,
      machineModelId, totalSeconds };
  } catch (error) {
    return { points: [], blocks: [], issue: `第 ${sourceLine} 行：${error.message}`, errorLine: sourceLine - 1, diagnostics, modal,
      controllerProfile: options.controllerProfile || SINUMERIK_PROFILE.id, machineModelId, totalSeconds: 0 };
  }
}

export function interpretSinumerik(text, options = {}) {
  const blocks = interpretSinumerikBlocks(text, options);
  for (;;) {
    const step = blocks.next();
    if (step.done) return step.value;
  }
}

export async function interpretSinumerikAsync(text, options = {}) {
  const { signal } = options;
  const blocks = interpretSinumerikBlocks(text, options);
  try {
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('程序解释已取消', 'AbortError');
      const step = blocks.next();
      if (step.done) return step.value;
      // Chromium 可优先安排解析续步，旧版 Qt WebEngine 用计时器创建下一轮事件循环。
      if (typeof globalThis.scheduler?.yield === 'function') await globalThis.scheduler.yield();
      else await new Promise(resolve => setTimeout(resolve, 0));
    }
  } finally {
    blocks.return();
  }
}

export const sinumerikPreview = interpretSinumerik;
