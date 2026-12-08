// 日期：2026-11-11；执行者：Codex。按 NC 程序块解释模态、宏和补偿，向场景输出刀尖位置。
import { Parser } from './node_modules/expr-eval-fork/dist/index.mjs';

const EPS = 1e-7, TAU = Math.PI * 2;
const clone = value => JSON.parse(JSON.stringify(value));
const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const planes = { 17: [0, 1, 2, 'I', 'J'], 18: [2, 0, 1, 'K', 'I'], 19: [1, 2, 0, 'J', 'K'] };
export const arcPlaneAxes = plane => planes[plane];
const argumentsMap = { A: 1, B: 2, C: 3, I: 4, J: 5, K: 6, D: 7, E: 8, F: 9, H: 11, M: 13, Q: 17, R: 18, S: 19, T: 20, U: 21, V: 22, W: 23, X: 24, Y: 25, Z: 26 };

export function defaultControllerData(system = 'mill') {
  return {
    workOffsets: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [54 + i, [0, 0, 0]])),
    tools: Object.fromEntries(Array.from({ length: 32 }, (_, i) => [i + 1, {
      length: 0, lengthWear: 0, radius: system === 'mill' ? ([5, 3, 6][i] || 5) : .8, radiusWear: 0,
      geometryX: 0, geometryZ: 0, wearX: 0, wearZ: 0, orientation: 3, physicalLength: 0, physicalX: 0, physicalZ: 0,
    }])), variables: {},
  };
}

export function defaultModal(system = 'mill') {
  return { motion: 0, plane: system === 'turn' ? 18 : 17, units: 21, absolute: true,
    feedMode: system === 'turn' ? 99 : 94, feed: system === 'turn' ? .2 : 100,
    spindleMode: 97, rpm: 800, maxRpm: 4000, spindle: 0, coolant: false, workSystem: 54,
    tool: 1, offset: system === 'turn' ? 1 : 0, h: 0, d: 0, lengthMode: 49, cutter: 40, retract: 98,
    cycle: null, modalMacro: null, scale: 1, scaleCenter: [0, 0, 0], rotation: 0, rotationCenter: [0, 0, 0],
    polar: false, mirror: [false, false, false], mirrorCenter: [0, 0, 0], localShift: [0, 0, 0] };
}

function stripComments(raw) {
  let depth = 0, code = '';
  for (const char of raw.toUpperCase().replace(/^\uFEFF/, '')) {
    if (char === ';' && depth === 0) break;
    if (char === '(') { depth++; continue; }
    if (char === ')') { if (!depth) throw Error('注释右括号没有配对'); depth--; continue; }
    if (!depth) code += char;
  }
  if (depth) throw Error('注释没有闭合');
  return code.replace(/%/g, '').trim();
}

function bracketEnd(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '[') depth++;
    if (text[i] === ']' && --depth === 0) return i + 1;
  }
  throw Error('表达式方括号没有配对');
}

function logicalExpression(text) {
  let result='';
  for(let i=0;i<text.length;i++){
    if(text[i]==='['||text[i]==='('){
      const opening=text[i],closing=opening==='['?']':')';let depth=1,end=i+1;
      for(;end<text.length;end++){if(text[end]===opening)depth++;if(text[end]===closing&&--depth===0)break;}
      if(depth)throw Error('表达式括号没有配对');
      result+='('+logicalExpression(text.slice(i+1,end))+')';i=end;
    }else result+=text[i];
  }
  for(const group of [['XOR','OR'],['AND']]){
    let depth=0,start=0,parts=[],ops=[];
    for(let i=0;i<result.length;i++){
      if(result[i]==='(')depth++;if(result[i]===')')depth--;
      if(!depth && !/[A-Z]/.test(result[i-1]||'')){const op=group.find(key=>result.startsWith(key,i));if(op){parts.push(result.slice(start,i));ops.push(op);i+=op.length-1;start=i+1;}}
    }
    if(ops.length){parts.push(result.slice(start));let output=logicalExpression(parts[0]);for(let i=0;i<ops.length;i++)output=`BIT${ops[i]}(${output},${logicalExpression(parts[i+1])})`;return output;}
  }
  return result;
}

// 复用表达式库的语法树运算，适配 FANUC 角度制、间接变量和关系运算。
export function macroExpression(input, variables = {}) {
  let text = String(input).toUpperCase().replace(/\s+/g, '');
  // 空变量与数值零的 EQ/NE 不相同；算术上下文中空变量才按零处理。
  text = text.replace(/#(\d+)(EQ|NE)#0|#0(EQ|NE)#(\d+)/g, (_, left, op, reverse, right) => {
    const n = Number(left ?? right), empty = n === 0 || variables[n] === undefined || variables[n] === null;
    return String((op || reverse) === 'EQ' ? Number(empty) : Number(!empty));
  });
  for (let pos = text.lastIndexOf('#'); pos >= 0; pos = text.lastIndexOf('#')) {
    let end, number;
    if (text[pos + 1] === '[') { end = bracketEnd(text, pos + 1); number = macroExpression(text.slice(pos + 2, end - 1), variables); }
    else { const match = text.slice(pos + 1).match(/^\d+/); if (!match) throw Error('宏变量编号缺失'); end = pos + 1 + match[0].length; number = Number(match[0]); }
    const n = Math.round(number);
    if (n < 0 || n > 99999) throw Error(`宏变量 #${n} 超出范围`);
    text = text.slice(0, pos) + `(${n === 0 ? 0 : Number(variables[n] ?? 0)})` + text.slice(end);
  }
  text = logicalExpression(text.replace(/ATAN\[([^\[\]]+)\]\/\[([^\[\]]+)\]/g, 'ATAN2($1,$2)'))
    .replace(/NE/g, ' != ').replace(/EQ/g, ' == ')
    .replace(/GE/g, ' >= ').replace(/GT/g, ' > ').replace(/LE/g, ' <= ').replace(/LT/g, ' < ')
    .replace(/MOD/g, ' % ');
  const parser = new Parser(), deg = Math.PI / 180;
  Object.assign(parser.functions, {
    SIN: x => Math.sin(x * deg), COS: x => Math.cos(x * deg), TAN: x => Math.tan(x * deg),
    ASIN: x => Math.asin(x) / deg, ACOS: x => Math.acos(x) / deg, ATAN: x => Math.atan(x) / deg,
    ATAN2: (y, x) => Math.atan2(y, x) / deg, SQRT: Math.sqrt, ABS: Math.abs,
    ROUND: x => Math.sign(x) * Math.round(Math.abs(x)), FIX: Math.trunc, FUP: x=>Math.sign(x)*Math.ceil(Math.abs(x)), EXP: Math.exp, LN: Math.log, POW: Math.pow,
    BITAND:(a,b)=>a&b, BITOR:(a,b)=>a|b, BITXOR:(a,b)=>a^b,
  });
  const result = Number(parser.evaluate(text));
  if (!Number.isFinite(result)) throw Error(`宏表达式结果无效：${input}`);
  return result;
}

function readValue(text, start) {
  let end = start;
  if (/[+-]/.test(text[end])) end++;
  if (text[end] === '[') end = bracketEnd(text, end);
  else if (text[end] === '#') {
    end++;
    if (text[end] === '[') end = bracketEnd(text, end);
    else { const m = text.slice(end).match(/^\d+/); if (!m) throw Error('宏变量编号缺失'); end += m[0].length; }
  } else {
    const m = text.slice(end).match(/^(?:\d+(?:\.\d*)?|\.\d+)/);
    if (!m) throw Error(`地址 ${text[start - 1]} 缺少数值`); end += m[0].length;
  }
  return end;
}

function wordsOf(code, vars) {
  const words = {}, gs = [], ms = [], addresses = [], text = code.replace(/\s+/g, '');
  let pos = 0;
  while (pos < text.length) {
    const letter = text[pos++]; if (!/[A-Z]/.test(letter)) throw Error(`未识别语法：${text.slice(pos - 1)}`);
    const end = readValue(text, pos), rawValue = text.slice(pos, end), value = macroExpression(rawValue, vars); pos = end;
    const directVariable = rawValue.match(/^#(\d+)$/);
    if (directVariable && (Number(directVariable[1]) === 0 || vars[directVariable[1]] === undefined || vars[directVariable[1]] === null)) continue;
    if (letter === 'G') gs.push(value);
    else if (letter === 'M') ms.push(value);
    else { addresses.push([letter, value]); words[letter] = value; }
  }
  const macro = gs.some(g => g === 65 || g === 66), seen = new Set();
  const repeatedIJK = macro && addresses.some(([key], index) => 'IJK'.includes(key) && addresses.slice(0, index).some(([prior]) => prior === key));
  const parameters = {}, occurrences = { I: 0, J: 0, K: 0 };
  for (const [key, value] of addresses) {
    if (seen.has(key) && !(macro && 'IJK'.includes(key))) throw Error(`地址 ${key} 在同一块重复`);
    seen.add(key);
    if (macro && repeatedIJK) {
      if (!'ABCIJKPL'.includes(key)) throw Error('重复 I/J/K 宏传参使用 A/B/C 与最多十组 I/J/K');
      if ('IJK'.includes(key)) {
        if (++occurrences[key] > 10) throw Error('宏传参最多十组 I/J/K');
        parameters[4 + (occurrences[key] - 1) * 3 + 'IJK'.indexOf(key)] = value;
      } else if ('ABC'.includes(key)) parameters[argumentsMap[key]] = value;
    } else if (macro && argumentsMap[key]) parameters[argumentsMap[key]] = value;
  }
  return { words, gs, ms, parameters };
}

export function arcGeometry(start, end, words, plane, clockwise, factor, system, radiusAddress = 'R') {
  const [a, b, c, ca, cb] = planes[plane];
  const physical = p => p.map((v, i) => system === 'turn' && i === 0 ? v / 2 : v);
  const s = physical(start), e = physical(end);
  let center;
  const sweepFrom = origin => {
    const angle = Math.atan2(s[b] - origin[1], s[a] - origin[0]);
    let sweep = Math.atan2(e[b] - origin[1], e[a] - origin[0]) - angle;
    if (clockwise && sweep >= 0) sweep -= TAU;
    if (!clockwise && sweep <= 0) sweep += TAU;
    return [angle, sweep];
  };
  if (words.R !== undefined) {
    if (words[ca] !== undefined || words[cb] !== undefined) throw Error(`圆弧 ${radiusAddress} 与 I/J/K 不能同时指定`);
    const r = Math.abs(words.R * factor), dx = e[a] - s[a], dy = e[b] - s[b], chord = Math.hypot(dx, dy);
    if (chord < EPS) throw Error(`${radiusAddress} 格式不能指定整圆，请使用 I/J/K`);
    if (chord > 2 * r + .002 || r < EPS) throw Error('圆弧半径小于弦长的一半');
    const h = Math.sqrt(Math.max(0, r * r - chord * chord / 4));
    const centers = [-1, 1].map(sign => [(s[a] + e[a]) / 2 - sign * dy / chord * h, (s[b] + e[b]) / 2 + sign * dx / chord * h]);
    center = centers.find(candidate => (Math.abs(sweepFrom(candidate)[1]) <= Math.PI + EPS) === (words.R >= 0)) || centers[0];
  } else {
    if (words[ca] === undefined && words[cb] === undefined) throw Error('圆弧缺少所在平面的圆心偏置');
    // 车床 I 为半径量，不跟随 X 的直径编程再除以二。
    center = [s[a] + (words[ca] || 0) * factor, s[b] + (words[cb] || 0) * factor];
  }
  const radius = Math.hypot(s[a] - center[0], s[b] - center[1]);
  if (radius < EPS) throw Error('圆弧半径为零');
  const endRadius = Math.hypot(e[a] - center[0], e[b] - center[1]);
  if (Math.abs(endRadius - radius) > Math.max(.01, radius * .0001)) throw Error(`圆弧起终点半径不一致 (${radius.toFixed(4)}/${endRadius.toFixed(4)})`);
  const [angle, sweep] = sweepFrom(center);
  return { a, b, c, center, radius, angle, sweep, start: s, end: e };
}

export function intersectOffsets(first, second, vertex) {
  const cross = (a, b) => a[0] * b[1] - a[1] * b[0], sub = (a, b) => [a[0] - b[0], a[1] - b[1]], candidates = [];
  if (!first.center && !second.center) {
    const u = sub(first.end, first.start), v = sub(second.end, second.start), det = cross(u, v);
    if (Math.abs(det) < EPS) return distance(first.end, second.start) < .002 ? first.end : null;
    const t = cross(sub(second.start, first.start), v) / det;
    candidates.push([first.start[0] + u[0] * t, first.start[1] + u[1] * t]);
  } else if (first.center && second.center) {
    const delta = sub(second.center, first.center), d = Math.hypot(...delta);
    if (d < EPS) return distance(first.end, second.start) < .002 ? first.end : null;
    const x = (first.radius ** 2 - second.radius ** 2 + d * d) / (2 * d), h2 = first.radius ** 2 - x * x;
    if (h2 < -EPS) return null;
    for (const sign of [-1, 1]) candidates.push([first.center[0] + x * delta[0] / d - sign * Math.sqrt(Math.max(0, h2)) * delta[1] / d, first.center[1] + x * delta[1] / d + sign * Math.sqrt(Math.max(0, h2)) * delta[0] / d]);
  } else {
    const line = first.center ? second : first, circle = first.center ? first : second;
    const u = sub(line.end, line.start), q = sub(line.start, circle.center);
    const aa = u[0] ** 2 + u[1] ** 2, bb = 2 * (u[0] * q[0] + u[1] * q[1]), cc = q[0] ** 2 + q[1] ** 2 - circle.radius ** 2, disc = bb * bb - 4 * aa * cc;
    if (disc < -EPS || aa < EPS) return null;
    for (const sign of [-1, 1]) { const t = (-bb + sign * Math.sqrt(Math.max(0, disc))) / (2 * aa); candidates.push([line.start[0] + t * u[0], line.start[1] + t * u[1]]); }
  }
  return candidates.sort((a, b) => distance(a, vertex) - distance(b, vertex))[0];
}

function compensate(motions, system) {
  const physical = p => p.map((v, i) => system === 'turn' && i === 0 ? v / 2 : v);
  for (const motion of motions) {
    const [a, b] = planes[motion.plane], s = physical(motion.start), e = physical(motion.end);
    const radius = motion.compRadius * (motion.cutter === 41 ? 1 : -1), length = Math.hypot(e[a] - s[a], e[b] - s[b]);
    if (motion.cutter === 40 || !radius || (!motion.arc && length < EPS) || motion.lead) continue;
    const shape = { start: [s[a], s[b]], end: [e[a], e[b]], a, b };
    if (motion.arc) {
      const arc = motion.arc; shape.center = arc.center; shape.radius = arc.radius - Math.sign(arc.sweep) * radius;
      if (shape.radius <= EPS) throw Error(`第 ${motion.line + 1} 行刀补半径大于内圆弧半径`);
      shape.start = shape.start.map((v, i) => shape.center[i] + (v - shape.center[i]) * shape.radius / arc.radius);
      shape.end = shape.end.map((v, i) => shape.center[i] + (v - shape.center[i]) * shape.radius / arc.radius);
    } else {
      const shift = [-radius * (e[b] - s[b]) / length, radius * (e[a] - s[a]) / length];
      shape.start = shape.start.map((v, i) => v + shift[i]); shape.end = shape.end.map((v, i) => v + shift[i]);
    }
    motion.shape = shape;
  }
  let previous = null;
  for (const motion of motions) {
    if (motion.lead || motion.cutter === 40) { previous = null; continue; }
    if (!motion.shape) continue;
    if (previous && previous.plane === motion.plane && previous.cutter === motion.cutter) {
      const vertex = physical(motion.start), shape = motion.shape;
      const join = intersectOffsets(previous.shape, shape, [vertex[shape.a], vertex[shape.b]]);
      if (!join || distance(join, [vertex[shape.a], vertex[shape.b]]) > Math.max(1, Math.abs(motion.compRadius)) * 30) throw Error(`第 ${motion.line + 1} 行刀补轮廓无法相交，请检查进退刀和轮廓`);
      previous.shape.end = join; shape.start = join;
    }
    previous = motion;
  }
}

/** points.p 为刀尖位置；machine 为机械量；programmed 为工件编程坐标；blocks 保留实际执行次序。 */
export function interpretProgram(text, system = 'mill', options = {}) {
  const defaults = defaultControllerData(system), data = { ...defaults, ...clone(options.data || {}) };
  const modal = { ...defaultModal(system), ...clone(options.modal || {}) }, vars = { ...data.variables, ...options.variables };
  const workOffsets = data.workOffsets, tools = data.tools, motions = [], blocks = [], points = [], stack = [], lines = [];
  let current = [...(options.start || [0, 0, 0])], localShift = modal.localShift, pc = 0, steps = 0, activeLine = 0, serial = 0, block;
  let dataDirty = true, dataSnapshot;
  const snapshotData = () => { if(dataDirty) {dataSnapshot=clone(data);dataDirty=false;} return dataSnapshot; };
  const snapshotVariables = () => Object.fromEntries(Object.entries(vars).filter(([key])=>Number(key)<1000));
  const initial = [...current], programStarts = new Map();
  const append = (source, name) => source.split(/\r?\n/).forEach((raw, line) => lines.push({ raw, line, program: name }));
  append(text, options.name || 'MAIN'); const mainEnd = lines.length;
  for (const [name, source] of Object.entries(options.programs || {})) {
    if(!/^\s*O\s*\d+/im.test(source) && /^O?\d+$/i.test(name)) lines.push({raw:'O'+name.replace(/^O/i,''),line:-1,program:name});
    append(source, name);
  }
  const physicalTool = () => tools[modal.tool] || defaults.tools[1], offsetTool = () => tools[modal.offset] || defaults.tools[1];
  const ensureOffset = n => { if (!tools[n]) {tools[n] = { ...defaults.tools[1], radius: 0 };dataDirty=true;} return tools[n]; };
  const toolShift = () => system === 'mill'
    ? [0, 0, modal.lengthMode === 49 ? 0 : (modal.lengthMode === 43 ? 1 : -1) * ((tools[modal.h]?.length || 0) + (tools[modal.h]?.lengthWear || 0))]
    : [modal.offset ? (offsetTool().geometryX || 0) + (offsetTool().wearX || 0) : 0, 0, modal.offset ? (offsetTool().geometryZ || 0) + (offsetTool().wearZ || 0) : 0];
  const physicalShift = () => system === 'mill' ? [0, 0, physicalTool().physicalLength || 0] : [physicalTool().physicalX || 0, 0, physicalTool().physicalZ || 0];
  // 换刀会改变实际刀长；轨迹锚点必须固定使用开始解释时的刀具，不能读最终模态。
  const initialPhysicalShift = physicalShift();
  const workShift = () => (workOffsets[modal.workSystem] || [0, 0, 0]).map((v, i) => v + localShift[i]);
  const programmed = () => {
    const result = current.map((v, i) => v + physicalShift()[i] - toolShift()[i] - workShift()[i]);
    if (modal.rotation) { const angle = -modal.rotation * Math.PI / 180, dx = result[0] - modal.rotationCenter[0], dy = result[1] - modal.rotationCenter[1]; result[0] = modal.rotationCenter[0] + dx * Math.cos(angle) - dy * Math.sin(angle); result[1] = modal.rotationCenter[1] + dx * Math.sin(angle) + dy * Math.cos(angle); }
    for (let i = 0; i < 3; i++) result[i] = modal.scaleCenter[i] + (result[i] - modal.scaleCenter[i]) / modal.scale;
    for (let i = 0; i < 3; i++) if (modal.mirror[i]) result[i] = 2 * modal.mirrorCenter[i] - result[i];
    if (modal.polar) {
      const [a, b] = planes[modal.plane], first = result[a], second = result[b];
      result[a] = Math.hypot(first, second); result[b] = Math.atan2(second, first) * 180 / Math.PI;
    }
    return result;
  };
  const toTip = (p, machine = false) => p.map((v, i) => v + (machine ? 0 : workShift()[i] + toolShift()[i]) - physicalShift()[i]);
  const rpmAt = p => modal.spindleMode === 96 && system === 'turn' ? Math.min(modal.maxRpm, modal.rpm * 1000 / (Math.PI * Math.max(.01, Math.abs(p[0])))) : Math.min(modal.maxRpm, modal.rpm);
  const emit = (target, rapid = false, extra = {}) => {
    const radiusTable = tools[system === 'mill' ? modal.d : modal.offset] || {};
    const move = { start: [...current], end: [...target], line: block.line, program: block.program, block: block.id, rapid,
      plane: modal.plane, cutter: modal.cutter, compRadius: (radiusTable.radius || 0) + (radiusTable.radiusWear || 0),
      tool: modal.tool, toolRadius: Math.abs(physicalTool().radius || 0), toolLength: physicalTool().physicalLength || 0, physicalShift: physicalShift(), axisShift: toolShift(), workShift: workShift(),
      toolShape: physicalTool().shape || (modal.tool === 2 ? 'ball' : 'flat'),
      ...(block.toolChange ? { toolChange: { ...block.toolChange } } : {}),
      feed: modal.feed, feedMode: modal.feedMode, rpm: rpmAt(target), spindle: modal.spindle, coolant: modal.coolant, modal: clone(modal), ...extra };
    motions.push(move); current = [...target]; return move;
  };
  const locateN = number => {
    const owner = lines[pc].scope;
    const target = lines.findIndex(row => row.scope === owner && Number(row.code.match(/^N\s*(\d+)/)?.[1] ?? -1) === number);
    if (target < 0) throw Error(`没有找到 N${number}`); return target;
  };
  const readVars = () => {
    const prog = programmed();
    for (let i = 0; i < 3; i++) { vars[5021 + i] = current[i] + physicalShift()[i]; vars[5041 + i] = prog[i]; }
    vars[4001] = modal.motion; vars[4002] = modal.plane; vars[4003] = modal.absolute ? 90 : 91; vars[4006] = modal.units; vars[4014] = modal.workSystem;
    vars[4109] = modal.feed; vars[4119] = modal.rpm; vars[4120] = modal.tool;
    for (const [n, t] of Object.entries(tools)) {
      const i = Number(n); vars[2000 + i] = t.length || 0;
      vars[11000 + i] = t.length || 0; vars[10000 + i] = t.lengthWear || 0;
      vars[13000 + i] = t.radius || 0; vars[12000 + i] = t.radiusWear || 0;
    }
    for (let n = 54; n <= 59; n++) (workOffsets[n] || []).forEach((v, i) => { vars[5221 + (n - 54) * 20 + i] = v; });
  };
  const assign = (number, value) => {
    if (number === 0) throw Error('#0 是空变量，不能写入');
    if (!Number.isInteger(number) || number < 1 || number > 99999) throw Error('宏变量编号无效');
    if (number === 3000) throw Error(`宏程序报警 ${value}`);
    const toolVariable = [[2000,'length'],[10000,'lengthWear'],[11000,'length'],[12000,'radiusWear'],[13000,'radius']].find(([base]) => number > base && number <= base + 400);
    if (number >= 4000 && !(number >= 5221 && number <= 5323) && !toolVariable) throw Error(`系统变量 #${number} 只读`);
    vars[number] = value;
    if(number>=2000) dataDirty=true;
    if (toolVariable) ensureOffset(number - toolVariable[0])[toolVariable[1]] = value;
    for (let n = 54; n <= 59; n++) for (let i = 0; i < 3; i++) if (number === 5221 + (n - 54) * 20 + i) workOffsets[n][i] = value;
  };
  const callMacro = (definition, returnTo, modalCall = false) => {
    const target = programStarts.get(definition.number);
    if (target === undefined) throw Error(`子程序 O${definition.number} 未加载，请导入包含它的程序文件`);
    if (stack.length >= 16 || definition.repeat < 1 || definition.repeat > 10000) throw Error('宏调用层数/重复次数超限');
    const locals = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i + 1, vars[i + 1]]));
    stack.push({ returnTo, target, repeat: definition.repeat, locals, modalCall });
    for (let i = 1; i <= 33; i++) delete vars[i];
    Object.assign(vars, definition.parameters);
    pc = target;
  };
  try {
    let sourceName = '', scope = '';
    for (let i = 0; i < lines.length; i++) {
      const row = lines[i]; activeLine = row.line; row.code = stripComments(row.raw);
      if(sourceName !== row.program) {sourceName=row.program;scope=sourceName;}
      const o = row.code.match(/^\/?\s*O\s*(\d+)/);
      if (o) { if (programStarts.has(Number(o[1]))) throw Error(`程序号 O${o[1]} 重复`); programStarts.set(Number(o[1]), i); scope=sourceName+':O'+Number(o[1]); }
      row.scope=scope;
    }
    const loopStack = [], loopPairs = new Map();
    lines.forEach((row, i) => {
      const code = row.code.replace(/^\/?\s*(?:N\s*\d+)?\s*/, '');
      const start = code.match(/^WHILE\s*\[.*\]\s*DO\s*([123])$/), end = code.match(/^END\s*([123])$/);
      if (start) { if (loopStack.some(x => x.id === start[1])) throw Error(`第 ${row.line + 1} 行 DO 编号重叠`); loopStack.push({ index: i, id: start[1], program: row.program }); }
      if (end) { const begin = loopStack.pop(); if (!begin || begin.id !== end[1] || begin.program !== row.program) throw Error(`第 ${row.line + 1} 行 END 没有匹配 WHILE`); loopPairs.set(begin.index, i); loopPairs.set(i, begin.index); }
    });
    if (loopStack.length) throw Error('WHILE 没有匹配 END');
    while (pc < lines.length) {
      if (pc >= mainEnd && !stack.length) break;
      if (++steps > (options.maxSteps || 100000)) throw Error('块执行次数超限，请检查循环条件');
      const row = lines[pc]; activeLine = row.line; let code = row.code;
      if (!code || (options.blockSkip && code.startsWith('/'))) { pc++; continue; }
      const skip = code.startsWith('/'); code = code.replace(/^\/\s*/, '').replace(/^N\s*\d+\s*/, '').replace(/^O\s*\d+\s*/, '');
      if (!code) { pc++; continue; } readVars();
      if (code.startsWith('WHILE')) {
        const match = code.match(/^WHILE\s*(\[.*\])\s*DO\s*([123])$/);
        if (!match || !loopPairs.has(pc)) throw Error('WHILE 格式应为 WHILE[条件]DO1');
        pc = macroExpression(match[1], vars) ? pc + 1 : loopPairs.get(pc) + 1; continue;
      }
      if (/^END\s*[123]$/.test(code)) { pc = loopPairs.get(pc); continue; }
      if (code.startsWith('IF')) {
        const start = code.indexOf('['); if (start < 0) throw Error('IF 缺少条件');
        const end = bracketEnd(code, start), condition = macroExpression(code.slice(start, end), vars), tail = code.slice(end).trim();
        if (condition) code = tail.replace(/^THEN\s*/, ''); else { pc++; continue; }
      }
      if (/^GOTO/.test(code)) { pc = locateN(macroExpression(code.replace(/^GOTO\s*/, ''), vars)); continue; }
      if (code.startsWith('#')) {
        const match = code.match(/^#(\d+|\[.*?\])\s*=\s*(.+)$/); if (!match) throw Error('宏赋值格式无效');
        const assigned = match[2].trim() === '#0' ? null : macroExpression(match[2], vars);
        assign(macroExpression(match[1], vars), assigned); pc++; continue;
      }
      const { words: w, gs, ms, parameters } = wordsOf(code, vars);
      block = { id: serial++, line: row.line, program: row.program, code: row.raw, start: [...current], skip, events: [], data: snapshotData(), variables: snapshotVariables() }; blocks.push(block);
      if(system==='mill' && gs.some(g=>[70,71,72,96,97].includes(g))) throw Error('该 G 指令不属于当前已实现的 0iM 指令组');
      if(system==='turn' && gs.some(g=>[43,44,45,46,47,48,49,51,65.1,68,69,73,80,81,82,83,84,85,86,89,93,95].includes(g))) throw Error('该 G 指令不属于当前已实现的 0iT 指令组');
      if(system==='turn' && gs.some(g=>[15,16].includes(g))) throw Error('G15/G16 极坐标仅属于 0iM 平面加工');
      // G65/G66 中的 F/S/T 等是宏参数，不能先作为机床状态执行。
      if(gs.includes(65) || gs.includes(66)){
        if(gs.length!==1 || ms.length)throw Error('G65/G66 宏调用单独成块');
        const definition = { number: w.P, repeat: w.L ?? 1, parameters };
        if (!Number.isInteger(definition.number) || !Number.isInteger(definition.repeat) || definition.repeat < 1 || definition.repeat > 10000) throw Error('宏程序号与重复次数必须为正整数');
        if (!programStarts.has(definition.number)) throw Error(`子程序 O${definition.number} 未加载，请导入包含它的程序文件`);
        if (gs.includes(66)) { modal.modalMacro = definition; pc++; continue; }
        callMacro(definition, pc + 1); continue;
      }
      for (const key of Object.keys(w)) if (!'XYZUVWFIJKRSPQNLTHDABC'.includes(key)) throw Error(`地址 ${key} 尚未实现`);
      if (system === 'turn' && (w.Y !== undefined || gs.some(g => [17, 19].includes(g)))) throw Error('0iT 只配置 X/Z 两轴');
      if ('ABC'.split('').some(key => w[key] !== undefined) && !gs.includes(65)) throw Error('当前机床未配置旋转轴');
    const groups = new Map(), oldCutter = modal.cutter;
      const groupFor = g => {
        if ([0, 1, 2, 3, 80, 73, 74, 76, 77, 81, 82, 83, 84, 85, 86, 87, 88, 89, ...(system === 'turn' ? [90, 92, 94] : [])].includes(g)) return 'motion';
        for (const group of [[15, 16], [17, 18, 19], [20, 21], [40, 41, 42], [43, 44, 49], [50.1, 51.1], [54, 55, 56, 57, 58, 59], [system === 'turn' ? -1 : 90, 91], [93, ...(system === 'turn' ? [98, 99] : [94, 95])], [96, 97], ...(system === 'mill' ? [[98, 99]] : [])]) if (group.includes(g)) return group.join('/');
        return null;
      };
      for (const g of gs) { const group = groupFor(g); if (group && groups.has(group)) throw Error(`同一模态组出现 G${groups.get(group)} 和 G${g}`); if (group) groups.set(group, g); }
      for (const g of gs) {
        if ([0, 1, 2, 3].includes(g)) { modal.motion = g; modal.cycle = null; }
        else if ([17, 18, 19].includes(g)) modal.plane = g;
        else if ([20, 21].includes(g)) modal.units = g;
        else if (g === 90 && system === 'mill') modal.absolute = true;
        else if (g === 91) { if (system === 'turn') throw Error('0iT 增量使用 U/W'); modal.absolute = false; }
        else if ([40, 41, 42].includes(g)) modal.cutter = g;
        else if ([43, 44, 49].includes(g) && system === 'mill') modal.lengthMode = g;
        else if (g >= 54 && g <= 59) modal.workSystem = g;
        else if ([93, 94, 95].includes(g) && system === 'mill') modal.feedMode = g;
        else if ([98, 99].includes(g)) { if (system === 'mill') modal.retract = g; else modal.feedMode = g; }
        else if ([96, 97].includes(g) && system === 'turn') modal.spindleMode = g;
        else if (g === 80) modal.cycle = null;
        else if (g === 67) modal.modalMacro = null;
        else if (system === 'mill' && [73, 74, 76, 77, 81, 82, 83, 84, 85, 86, 87, 88, 89].includes(g)) modal.cycle = { type: g, initial: current[planes[modal.plane][2]] };
        else if (system === 'turn' && [90, 92, 94].includes(g)) modal.cycle = { type: g };
        else if (![4, 10, 15, 16, 28, 30, 45, 46, 47, 48, 50, 50.1, 51, 51.1, 52, 53, 65, 68, 69, 70, 71, 72, 74, 75, 76, 77, 87, 88, 92].includes(g)) throw Error(`G${g} 尚未实现`);
      }
      const factor = modal.units === 20 ? 25.4 : 1;
      if (w.F !== undefined) { if (w.F <= 0) throw Error('进给 F 必须大于零'); modal.feed = w.F * (modal.feedMode === 93 ? 1 : factor); }
      if (w.S !== undefined) { if (w.S < 0) throw Error('主轴 S 不能为负'); if (system === 'turn' && gs.includes(50)) modal.maxRpm = w.S; else modal.rpm = w.S; }
      if (w.H !== undefined) { if (!Number.isInteger(w.H) || w.H < 0 || w.H > 400) throw Error('H 补偿号范围 0–400'); modal.h = w.H; if(w.H) ensureOffset(w.H); }
      if (w.D !== undefined) { if (!Number.isInteger(w.D) || w.D < 0 || w.D > 400) throw Error('D 补偿号范围 0–400'); modal.d = w.D; if(w.D) ensureOffset(w.D); }
      const machineBeforeTool = current.map((v,i)=>v+physicalShift()[i]), oldTool = modal.tool;
      if (w.T !== undefined) {
        if(!Number.isInteger(w.T)) throw Error('T 刀号必须为整数');
        if (system === 'mill' && (w.T < 1 || w.T > 32)) throw Error('T 刀号范围 1–32');
        if (system === 'turn') { modal.tool = Math.floor(w.T / 100); modal.offset = w.T % 100; }
        else if (ms.includes(6)) modal.tool = w.T; else modal.pendingTool = w.T;
        if (modal.tool < 1 || modal.tool > 32 || modal.offset > 32) throw Error('刀具/补偿号范围 1–32');
        block.events.push({ type: 'tool', tool: modal.tool });
      }
      if (ms.includes(6) && system === 'mill' && w.T === undefined) { modal.tool = modal.pendingTool || modal.tool; block.events.push({ type: 'tool', tool: modal.tool }); }
      if(modal.tool !== oldTool) {
        current=machineBeforeTool.map((v,i)=>v-physicalShift()[i]);
        // 仅实际装刀/刀位发生变化才启动换刀任务；单独 T 预选不触发机械动画。
        block.toolChange = { fromTool: oldTool, toTool: modal.tool };
      }
      if(ms.includes(6)) { modal.spindle=0; block.events.push({type:'spindle',value:0}); }
      for (const m of ms) {
        if ([3, 4, 5].includes(m)) { modal.spindle = m === 5 ? 0 : m === 3 ? 1 : -1; block.events.push({ type: 'spindle', value: modal.spindle }); }
        else if ([7, 8, 9].includes(m)) { modal.coolant = m !== 9; block.events.push({ type: 'coolant', value: modal.coolant }); }
        else if ([0, 1].includes(m)) block.events.push({ type: 'stop', optional: m === 1 });
        else if ([2, 30].includes(m)) { block.events.push({ type: 'end' }); modal.spindle = 0; modal.coolant = false; }
        else if (![6, 98, 99].includes(m)) throw Error(`M${m} 尚未实现`);
      }
      if (ms.includes(98) || gs.includes(65)) {
        const encoded = Math.trunc(w.P || 0), number = encoded % 10000, target = programStarts.get(number);
        if (target === undefined) throw Error(`子程序 O${number} 未加载，请导入包含它的程序文件`);
        if (stack.length >= 16) throw Error('子程序嵌套超过 16 层');
        const repeat = Math.trunc(w.L ?? (encoded >= 10000 ? Math.floor(encoded / 10000) : 1)); if (repeat < 1 || repeat > 10000) throw Error('子程序重复次数无效');
        const locals = gs.includes(65) ? Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i + 1, vars[i + 1]])) : null;
        stack.push({ returnTo: pc + 1, target, repeat, locals });
        if (locals) { for (let i = 1; i <= 33; i++) delete vars[i]; for (const [key, n] of Object.entries(argumentsMap)) if (w[key] !== undefined) vars[n] = w[key]; }
        pc = target; continue;
      }
      if (ms.includes(99)) {
        const call = stack.at(-1); if (!call) { if (w.P !== undefined) { pc = locateN(w.P); continue; } break; }
        if (--call.repeat > 0) { pc = call.target; continue; }
        stack.pop(); if (call.locals) for (let i = 1; i <= 33; i++) { if (call.locals[i] === undefined) delete vars[i]; else vars[i] = call.locals[i]; }
        pc = call.returnTo; continue;
      }
      if (gs.includes(10)) {
        dataDirty=true;
        if (w.L === 2 || w.L === 20) {
          if (!Number.isInteger(w.P) || w.P < 1 || w.P > 6) throw Error('G10 L2/L20 的 P 范围 1–6');
          const offset = workOffsets[53 + w.P];
          'XYZ'.split('').forEach((axis, i) => { if (w[axis] !== undefined) offset[i] = w.L === 20 ? current[i] + physicalShift()[i] - toolShift()[i] - w[axis] * factor : (modal.absolute ? 0 : offset[i]) + w[axis] * factor; });
        } else if (system === 'mill' && [10, 11, 12, 13].includes(w.L)) {
          if (!Number.isInteger(w.P) || w.P < 1 || w.P > 400 || w.R === undefined) throw Error('G10 刀补需要 P1–400 与 R'); ensureOffset(w.P)[{ 10: 'length', 11: 'lengthWear', 12: 'radius', 13: 'radiusWear' }[w.L]] = w.R * factor;
        } else throw Error('G10 支持 L2/L20 工件偏置与 L10–L13 铣刀补偿');
        pc++; continue;
      }
      if (gs.includes(15) || gs.includes(16)) {
        if (system !== 'mill') throw Error('G15/G16 极坐标仅属于 0iM');
        modal.polar = gs.includes(16);
        if (!'XYZUVW'.split('').some(axis => w[axis] !== undefined)) { pc++; continue; }
      }
      if (gs.includes(50.1) || gs.includes(51.1)) {
        const enable = gs.includes(51.1), axes = system === 'mill' ? [0, 1, 2] : [0, 2];
        const selected = axes.filter(i => w['XYZ'[i]] !== undefined);
        if (enable && !selected.length) throw Error('G51.1 镜像需要指定 X/Y/Z 镜像中心');
        for (const i of selected.length ? selected : axes) {
          if (enable) { modal.mirror[i] = true; modal.mirrorCenter[i] = w['XYZ'[i]] * factor; }
          else modal.mirror[i] = false;
        }
        pc++; continue;
      }
      const hasAxes = 'XYZUVW'.split('').some(axis => w[axis] !== undefined), prog = programmed(), targetProgram = [...prog];
      const invokeModalMacro = nextPc => {
        const last = motions.at(-1);
        if (!modal.modalMacro || stack.some(call => call.modalCall) || !last || last.block !== block.id || last.eventOnly) return false;
        callMacro(modal.modalMacro, nextPc, true); return true;
      };
      if (system === 'turn' && gs.includes(76)) {
        if(w.X===undefined && w.Z===undefined) {
          const packed=Math.trunc(w.P||10060);
          const angle = w.A ?? packed % 100;
          if (angle <= 0 || angle >= 90) throw Error('G76 刀尖角度应在 1–89 度');
          modal.threadCycle={finishPasses:Math.max(1,Math.floor(packed/10000)),chamfer:Math.floor(packed/100)%100,angle,minDepth:(w.Q||50)*.001,finishAllowance:Math.abs(w.R||0)*factor};
          pc++;continue;
        }
        const setup=modal.threadCycle||{finishPasses:1,chamfer:0,angle:60,minDepth:.05,finishAllowance:0};
        if(w.X===undefined||w.Z===undefined||!(w.P>0)||!(w.Q>0)||!(modal.feed>0)) throw Error('G76 第二块需要 X/Z、正的 P/Q 与螺距 F');
        const origin=[...current], target=toTip([w.X*factor,0,w.Z*factor]);
        const height=w.P*.001,first=w.Q*.001,direction=Math.sign(target[0]-origin[0])||-1;
        const crest=target[0]-direction*2*height, taper=(w.R||0)*factor, fullDepth=Math.max(0,height-setup.finishAllowance);
        const threadLength=Math.abs(target[2]-origin[2]), chamferDistance=Math.min(threadLength*.25, Math.abs(setup.chamfer)*Math.max(modal.feed,.001)/100);
        let depth=0,pass=0;
        const threadPass=(cutDepth,passNumber)=>{
          const x=crest+direction*2*cutDepth, entry=[x-2*taper,0,origin[2]], angle=Math.max(1,Math.min(89,setup.angle))*Math.PI/180;
          const flank=(passNumber%2===0?1:-1), slant=Math.min(threadLength*.25,Math.abs(cutDepth)/Math.tan(angle));
          const flankStart=[x,0,origin[2]+flank*slant], tailZ=target[2]-Math.sign(target[2]-origin[2])*chamferDistance;
          emit(entry,true,{cutter:40,threadPass:passNumber,threadAngle:setup.angle,threadTaper:taper});
          emit(flankStart,false,{cutter:40,threading:true,threadInfeed:'angled',threadAngle:setup.angle,threadPass:passNumber,feedMode:99});
          emit([x,0,tailZ],false,{cutter:40,threading:true,threadInfeed:'flank',threadAngle:setup.angle,threadPass:passNumber,feedMode:99});
          if (Math.abs(tailZ-target[2])>EPS) emit([x,0,target[2]],false,{cutter:40,threading:true,threadRetraction:'chamfer',threadAngle:setup.angle,threadPass:passNumber,feedMode:99});
          emit([origin[0],0,target[2]],true,{cutter:40,threadRetraction:true,threadPass:passNumber});emit(origin,true,{cutter:40,threadRetraction:true,threadPass:passNumber});
        };
        while(depth<fullDepth-EPS){if(++pass>10000)throw Error('G76切削次数超过10000');depth=Math.min(fullDepth,Math.max(depth+setup.minDepth,first*Math.sqrt(pass)));threadPass(depth,pass);}
        for(let i=0;i<setup.finishPasses;i++)threadPass(height,pass+i+1);
        block.modal=clone(modal);block.end=[...current];pc++;if(invokeModalMacro(pc))continue;continue;
      }
      if(system==='turn' && gs.some(g=>[74,75].includes(g))){
        const g=gs.find(g=>[74,75].includes(g));
        if(!hasAxes){modal.groove={retract:Math.abs(w.R||0)*factor};pc++;continue;}
        const cutAxis=g===74?2:0,stepAxis=g===74?0:2,origin=[...current],target=toTip([w.X===undefined?prog[0]:w.X*factor,0,w.Z===undefined?prog[2]:w.Z*factor]);
        const peck=Math.abs(g===74?w.Q||0:w.P||0)*.001*(cutAxis===0?2:1),step=Math.abs(g===74?w.P||0:w.Q||0)*.001*(stepAxis===0?2:1);
        if(!(peck>0))throw Error(`G${g}需要正的${g===74?'Q':'P'}切深（最小单位）`);
        const direction=Math.sign(target[cutAxis]-origin[cutAxis])||-1,span=Math.abs(target[stepAxis]-origin[stepAxis]);
        if(span>EPS&&!(step>0))throw Error(`G${g}需要横向步距`);
        const count=span>EPS?Math.ceil(span/step):0;if(count>10000)throw Error('切槽次数超过10000');
        for(let groove=0;groove<=count;groove++){
          const start=[...origin];start[stepAxis]=origin[stepAxis]+Math.sign(target[stepAxis]-origin[stepAxis])*Math.min(span,groove*step);emit(start,true,{cutter:40});
          let value=start[cutAxis],pecks=0;
          while((target[cutAxis]-value)*direction>EPS){
            if(++pecks>10000)throw Error('切槽啄进次数超过10000');value+=direction*Math.min(peck,Math.abs(target[cutAxis]-value));
            const cut=[...start];cut[cutAxis]=value;emit(cut,false,{cutter:40});
            if((target[cutAxis]-value)*direction>EPS){cut[cutAxis]-=direction*(modal.groove?.retract||.5)*(cutAxis===0?2:1);emit(cut,true,{cutter:40});}
          }
          emit(start,true,{cutter:40});
        }
        emit(origin,true,{cutter:40});block.modal=clone(modal);block.end=[...current];pc++;if(invokeModalMacro(pc))continue;continue;
      }
      if (system === 'turn' && gs.some(g => [70,71,72].includes(g))) {
        const g = gs.find(g => [70,71,72].includes(g));
        if (g !== 70 && w.P === undefined) {
          const depth = Math.abs((g === 71 ? w.U : w.W) || 0) * factor;
          if (!depth) throw Error(`G${g} 第一块需要正的${g === 71 ? 'U' : 'W'}切深`);
          modal.rough = {type:g,depth,retract:Math.abs(w.R || 0)*factor}; pc++; continue;
        }
        if (w.P === undefined || w.Q === undefined) throw Error(`G${g} 需要 P/Q 轮廓段号`);
        const from = locateN(w.P), to = locateN(w.Q);
        if (to < from) throw Error('车削轮廓 Q 必须位于 P 后');
        const profileSource = lines.slice(from,to+1).map(row => row.raw).join('\n');
        const profile = interpretProgram(profileSource,'turn',{data, programs:options.programs, modal:{...modal,modalMacro:null,cycle:null,rough:null,cutter:g===70?modal.cutter:40},start:current,maxSteps:10000});
        if (profile.issue) throw Error(`车削轮廓：${profile.issue}`);
        const contour = profile.points.filter(p=>!p.anchor);
        if (g === 70) {
          for (const p of contour) emit(p.p,p.rapid,{cutter:40,feed:p.feed,feedMode:p.modal.feedMode});
          emit(block.start,true,{cutter:40});
        } else {
          const rough = modal.rough;
          if (!rough || rough.type !== g) throw Error(`G${g} 缺少切深定义块`);
          const cutAxis = g===71?2:0, stepAxis=g===71?0:2, physicalFactor=stepAxis===0?2:1;
          const allowance = [w.U || 0,0,w.W || 0].map(v=>v*factor);
          const vertices = contour.map(p=>p.p.map((v,i)=>v+allowance[i]));
          if (vertices.length<2) throw Error('车削轮廓至少需要两点');
          const origin=[...current], cutDirection=Math.sign(vertices.at(-1)[cutAxis]-vertices[0][cutAxis])||-1;
          const minimum=Math.min(...vertices.map(p=>p[stepAxis])), maximum=Math.max(...vertices.map(p=>p[stepAxis]));
          const target=origin[stepAxis]>maximum+EPS?minimum:origin[stepAxis]<minimum-EPS?maximum:minimum;
          const stepDirection=Math.sign(target-origin[stepAxis])||-1;
          const monotonic=vertices.every((vertex,i)=>i===0||(vertex[cutAxis]-vertices[i-1][cutAxis])*cutDirection>=-.01);
          let pass=origin[stepAxis],passes=0;
          while((target-pass)*stepDirection>EPS) {
            if(++passes>10000) throw Error('粗车次数超过10000，请检查切深');
            pass += stepDirection*Math.min(Math.abs(target-pass),rough.depth*physicalFactor);
            if (!monotonic) {
              // II 型轮廓允许凹槽/回退：每个切深沿完整轮廓走一遍，超出当前切深的段落压到切深面。
              const entry=[...origin]; entry[stepAxis]=pass; emit(entry,true,{cutter:40,roughType:2});
              for (let segment=0; segment<vertices.length; segment++) {
                const cut=[...vertices[segment]];
                if ((cut[stepAxis]-pass)*stepDirection<0) cut[stepAxis]=pass;
                emit(cut,false,{cutter:40,roughType:2,contourSegment:segment});
              }
              const retract=[...entry]; retract[stepAxis]-=stepDirection*rough.retract*physicalFactor;
              emit(retract,true,{cutter:40,roughType:2});
              continue;
            }
            let limit=vertices.at(-1)[cutAxis];
            for(let i=1;i<vertices.length;i++) {
              const a=vertices[i-1],b=vertices[i];
              if((a[stepAxis]-pass)*stepDirection>=0 && (b[stepAxis]-pass)*stepDirection<=0 && Math.abs(b[stepAxis]-a[stepAxis])>EPS) {
                const t=(pass-a[stepAxis])/(b[stepAxis]-a[stepAxis]);limit=a[cutAxis]+t*(b[cutAxis]-a[cutAxis]);break;
              }
            }
            const entry=[...origin];entry[stepAxis]=pass;emit(entry,true,{cutter:40});
            const cut=[...entry];cut[cutAxis]=limit;emit(cut,false,{cutter:40});
            const retract=[...cut];retract[stepAxis]-=stepDirection*rough.retract*physicalFactor;retract[cutAxis]-=cutDirection*rough.retract*(cutAxis===0?2:1);emit(retract,true,{cutter:40});
            retract[cutAxis]=origin[cutAxis];emit(retract,true,{cutter:40});
          }
          emit(origin,true,{cutter:40});
        }
        block.modal=clone(modal);block.end=[...current];
        pc = pc < from && g!==70 ? to+1 : pc+1;if(invokeModalMacro(pc))continue;continue;
      }
      'XYZ'.split('').forEach((axis, i) => { if (w[axis] !== undefined) targetProgram[i] = (modal.absolute || system === 'turn' ? 0 : prog[i]) + w[axis] * factor; });
      if (system === 'turn') { if (w.U !== undefined) targetProgram[0] += w.U * factor; if (w.W !== undefined) targetProgram[2] += w.W * factor; if (w.V !== undefined) throw Error('0iT 未配置 V 轴'); }
      else if ('UVW'.split('').some(axis => w[axis] !== undefined)) throw Error('0iM 增量使用 G91 X/Y/Z');
      if (gs.includes(52) || (gs.includes(92) && system === 'mill') || (gs.includes(50) && system === 'turn' && hasAxes)) {
        'XYZ'.split('').forEach((axis, i) => { if (w[axis] !== undefined) localShift[i] = gs.includes(52) ? w[axis] * factor : current[i] + physicalShift()[i] - toolShift()[i] - workOffsets[modal.workSystem][i] - w[axis] * factor; }); pc++; continue;
      }
      if (gs.includes(51) || (gs.includes(50) && system === 'mill')) {
        modal.scale = gs.includes(50) ? 1 : w.P ?? 1; if (Math.abs(modal.scale) < EPS) throw Error('G51 缩放比例不能为零');
        modal.scaleCenter = 'XYZ'.split('').map((axis, i) => w[axis] === undefined ? prog[i] : w[axis] * factor); pc++; continue;
      }
      if (gs.includes(68) || gs.includes(69)) { if (modal.plane !== 17) throw Error('当前 G68 使用 G17 平面旋转'); modal.rotation = gs.includes(69) ? 0 : w.R || 0; modal.rotationCenter = [w.X || 0, w.Y || 0, 0].map(v => v * factor); pc++; continue; }
      if (gs.includes(4)) { emit(current, false, { dwell: w.X !== undefined ? w.X : (w.P || 0) / 1000, cutter: 40 }); pc++; continue; }
      if (gs.includes(28) || gs.includes(30)) {
        const axes = system === 'mill' ? [0, 1, 2] : [0, 2], selected = axes.filter(i => w['XYZ'[i]] !== undefined || (system === 'turn' && w[i === 0 ? 'U' : 'W'] !== undefined));
        if (hasAxes) emit(toTip(targetProgram), true, { cutter: 40 });
        const home = options.reference || (system === 'mill' ? [0, 0, 50] : [100, 0, 100]), destination = [...current];
        for (const i of selected.length ? selected : axes) destination[i] = home[i] - physicalShift()[i];
        emit(destination, true, { cutter: 40, reference: selected.length ? selected : axes }); pc++; if (invokeModalMacro(pc)) continue; continue;
      }
      let transformed = [...targetProgram];
      if (modal.polar) {
        const [a, b] = planes[modal.plane], radius = targetProgram[a], angle = targetProgram[b] * Math.PI / 180;
        transformed[a] = radius * Math.cos(angle); transformed[b] = radius * Math.sin(angle);
      }
      for (let i = 0; i < 3; i++) if (modal.mirror[i]) transformed[i] = 2 * modal.mirrorCenter[i] - transformed[i];
      transformed = transformed.map((v, i) => modal.scaleCenter[i] + (v - modal.scaleCenter[i]) * modal.scale);
      if (modal.rotation) { const angle = modal.rotation * Math.PI / 180, dx = transformed[0] - modal.rotationCenter[0], dy = transformed[1] - modal.rotationCenter[1]; transformed[0] = modal.rotationCenter[0] + dx * Math.cos(angle) - dy * Math.sin(angle); transformed[1] = modal.rotationCenter[1] + dx * Math.sin(angle) + dy * Math.cos(angle); }
      // G53 为本块机械坐标，未编程轴保持机械量，且不经过工件旋转/缩放。
      if (gs.includes(53) && (!modal.absolute || ![0, 1].includes(modal.motion))) throw Error('G53 使用绝对 G0/G1 机械定位');
      const target = gs.includes(53)
        ? current.map((v, i) => w['XYZ'[i]] === undefined ? v : w['XYZ'[i]] * factor - physicalShift()[i])
        : toTip(transformed);
      const offsetG = gs.find(g => [45,46,47,48].includes(g));
      if (offsetG !== undefined) {
        if (system !== 'mill' || ![0,1].includes(modal.motion)) throw Error('G45–G48 用于铣削直线刀具偏置');
        const amount = ((tools[modal.d]?.radius || 0) + (tools[modal.d]?.radiusWear || 0)) * ({45:1,46:-1,47:2,48:-2}[offsetG]);
        for(let i=0;i<3;i++) if(w['XYZ'[i]] !== undefined) target[i] += Math.sign(target[i]-current[i]) * amount;
      }
      if (modal.cycle && system === 'mill' && hasAxes) {
        const cycle = modal.cycle, [a, b, c] = planes[modal.plane], drillAxis = 'XYZ'[c];
        if (w[drillAxis] !== undefined) cycle.depth = target[c];
        if (w.R !== undefined) cycle.r = modal.absolute ? toTip(targetProgram.map((v, i) => i === c ? w.R * factor : v))[c] : cycle.initial + w.R * factor;
        if (w.Q !== undefined) cycle.q = Math.abs(w.Q * factor); if (w.P !== undefined) cycle.dwell = w.P / 1000;
        if (cycle.depth === undefined || cycle.r === undefined) throw Error('固定循环首次调用需要钻深与 R 平面');
        if ([73, 83].includes(cycle.type) && !(cycle.q > 0)) throw Error('啄钻 Q 必须大于零');
        if (cycle.depth >= cycle.r) throw Error('钻孔深度必须低于 R 平面');
        const repeats = Math.trunc(w.L ?? 1); if (repeats < 1 || repeats > 10000) throw Error('循环 L 次数无效');
        for (let hole = 0; hole < repeats; hole++) {
          const pos = [...current]; pos[c] = Math.max(current[c], cycle.r); emit(pos, true, { cutter: 40 });
          pos[a] = target[a] + (modal.absolute ? 0 : hole * (target[a] - block.start[a])); pos[b] = target[b] + (modal.absolute ? 0 : hole * (target[b] - block.start[b])); emit(pos, true, { cutter: 40 });
          pos[c] = cycle.r; emit(pos, true, { cutter: 40 });
          if ([73, 83].includes(cycle.type)) {
            let depth = cycle.r, pecks = 0;
            while (depth > cycle.depth + EPS) {
              if (++pecks > 10000) throw Error('啄钻次数超过 10000，请检查 Q');
              if (depth < cycle.r) { pos[c] = depth + Math.min(1, cycle.q * .1); emit(pos, true, { cutter: 40 }); }
              depth = Math.max(cycle.depth, depth - cycle.q); pos[c] = depth; emit(pos, false, { cutter: 40 });
              if (depth > cycle.depth) { pos[c] = cycle.type === 83 ? cycle.r : depth + Math.min(1, cycle.q * .1); emit(pos, true, { cutter: 40 }); }
            }
          } else {
            pos[c] = cycle.depth;
            const tapping = [74, 84].includes(cycle.type), boring = [76, 77, 87, 88].includes(cycle.type);
            emit(pos, false, { cutter: 40, threading: tapping, tapping: tapping ? (cycle.type === 74 ? 'left' : 'right') : undefined,
              boring: boring ? cycle.type : undefined, spindleOrientation: boring && [76, 77, 87].includes(cycle.type) });
          }
          if ([82, 89].includes(cycle.type)) emit(pos, false, { dwell: cycle.dwell || 0, cutter: 40 });
          if ([74, 84].includes(cycle.type)) emit(pos, false, { dwell: .1, spindle: cycle.type === 74 ? -modal.spindle : modal.spindle, cutter: 40, tapping: cycle.type === 74 ? 'left' : 'right' });
          if ([76, 77, 86, 87, 88].includes(cycle.type)) block.events.push({ type: 'spindle', value: 0, oriented: [76, 77, 87].includes(cycle.type) });
          pos[c] = cycle.r; emit(pos, [74, 84, 85, 88, 89].includes(cycle.type) ? false : true, { cutter: 40,
            threading: [74, 84].includes(cycle.type), tapping: cycle.type === 74 ? 'left' : cycle.type === 84 ? 'right' : undefined,
            boringRetract: [76, 77, 87, 88].includes(cycle.type), spindle: [74, 84].includes(cycle.type) ? (cycle.type === 74 ? -modal.spindle : modal.spindle) : modal.spindle });
          if (modal.retract === 98) { pos[c] = Math.max(cycle.initial, cycle.r); emit(pos, true, { cutter: 40 }); }
        }
      } else if (modal.cycle && system === 'turn' && hasAxes) {
        const origin = [...current], cycle = modal.cycle;
        if (w.X !== undefined || w.U !== undefined) cycle.x = target[0]; if (w.Z !== undefined || w.W !== undefined) cycle.z = target[2]; if (w.R !== undefined) cycle.r = w.R * factor;
        if (cycle.x === undefined || cycle.z === undefined) throw Error('车削循环首次调用需要 X/Z 目标');
        if (cycle.type === 94) { emit([origin[0], 0, cycle.z], true); emit([cycle.x, 0, cycle.z + (cycle.r || 0)], false); emit([cycle.x, 0, origin[2]], true); }
        else { emit([cycle.x + 2 * (cycle.r || 0), 0, origin[2]], true); emit([cycle.x, 0, cycle.z], false, { threading: cycle.type === 92 }); emit([origin[0], 0, cycle.z], true); }
        emit(origin, true);
      }
      else if (hasAxes || ([2, 3].includes(modal.motion) && ['I', 'J', 'K'].some(key => w[key] !== undefined))) {
        const lead = oldCutter === 40 && modal.cutter !== 40;
        if ([2, 3].includes(modal.motion)) {
          if (lead || (oldCutter !== 40 && modal.cutter === 40)) throw Error('刀补建立/取消必须使用 G0/G1 直线');
          const arcWords = { ...w };
          for (const key of ['I', 'J', 'K']) if (w[key] !== undefined) arcWords[key] = w[key] * modal.scale;
          if (w.R !== undefined) arcWords.R = w.R * Math.abs(modal.scale);
          if (modal.rotation && modal.plane === 17) { const angle = modal.rotation * Math.PI / 180, i = arcWords.I || 0, j = arcWords.J || 0; arcWords.I = i * Math.cos(angle) - j * Math.sin(angle); arcWords.J = i * Math.sin(angle) + j * Math.cos(angle); }
          emit(target, false, { arc: arcGeometry(current, target, arcWords, modal.plane, modal.motion === 2, factor, system) });
        } else emit(target, modal.motion === 0, { lead });
      }
      block.modal = clone(modal); block.end = [...current]; block.data = snapshotData(); block.variables = snapshotVariables();
      if (!motions.length || motions.at(-1).block !== block.id) emit(current, false, { eventOnly: true });
      pc++; if (ms.some(m => [2, 30].includes(m))) break;
      // 模态宏只在定位块完成后进入，宏内部轴运动不递归触发同一个调用。
      if (modal.modalMacro && hasAxes && motions.at(-1)?.block === block.id && !motions.at(-1).eventOnly && !stack.some(call => call.modalCall)) {
        callMacro(modal.modalMacro, pc, true);
      }
    }
    compensate(motions, system);
    let previous = initial;
    if (options.start) points.push({ p: [...initial], machine: initial.map((v, i) => v + initialPhysicalShift[i]), programmed: [...initial], line: 0, block: -1, rapid: true, duration: 0, anchor: true });
    for (let index = 0; index < motions.length; index++) {
      const motion = motions[index], owner = blocks[motion.block]; if (motion.eventOnly && !options.events) continue;
      const toPhysical = p => p.map((v, i) => system === 'turn' && i === 0 ? v / 2 : v), toDiameter = p => p.map((v, i) => system === 'turn' && i === 0 ? v * 2 : v);
      const [a, b, c] = planes[motion.plane];
      let nextShape;
      if (motion.lead) for (let next = index + 1; next < motions.length && motions[next].cutter === motion.cutter; next++) { if (motions[next].shape) { nextShape = motions[next].shape; break; } }
      let start = toPhysical(motion.start), end = toPhysical(motion.end);
      if (motion.shape) { start[a] = motion.shape.start[0]; start[b] = motion.shape.start[1]; end[a] = motion.shape.end[0]; end[b] = motion.shape.end[1]; }
      if (motion.lead && nextShape) { end[a] = nextShape.start[0]; end[b] = nextShape.start[1]; }
      if (!motion.shape && !motion.lead && motion.cutter !== 40 && Math.hypot(end[a] - start[a], end[b] - start[b]) < EPS) {
        const carried = toPhysical(previous); start[a] = end[a] = carried[a]; start[b] = end[b] = carried[b];
      }
      const arc = motion.arc; let angle, sweep, radius;
      if (arc) {
        const center = motion.shape?.center || arc.center; radius = motion.shape?.radius || arc.radius;
        angle = Math.atan2(start[b] - center[1], start[a] - center[0]); sweep = Math.atan2(end[b] - center[1], end[a] - center[0]) - angle;
        if (arc.sweep < 0) { while (sweep >= -EPS) sweep -= TAU; } else { while (sweep <= EPS) sweep += TAU; } motion.arcCenter = center;
      }
      const samples = arc ? Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 90)), Math.ceil(Math.abs(sweep) * radius / .5)) : 1;
      if (points.length + samples > 200000) throw Error('轨迹超过 200000 点，请分段运行程序');
      const tipVector = system === 'turn' && motion.cutter !== 40 && motion.compRadius ? ({ 1: [1, 1], 2: [-1, 1], 3: [-1, -1], 4: [1, -1], 5: [0, 1], 6: [-1, 0], 7: [0, -1], 8: [1, 0], 9: [0, 0] }[tools[motion.modal.offset]?.orientation || 3]) : [0, 0];
      for (let sample = 1; sample <= samples; sample++) {
        const t = sample / samples, physical = sample === samples ? [...end] : start.map((v, i) => v + (end[i] - v) * t);
        if (arc && sample !== samples) { physical[a] = motion.arcCenter[0] + radius * Math.cos(angle + sweep * t); physical[b] = motion.arcCenter[1] + radius * Math.sin(angle + sweep * t); physical[c] = start[c] + (end[c] - start[c]) * t; }
        if (system === 'turn') { physical[0] -= tipVector[0] * motion.compRadius; physical[2] -= tipVector[1] * motion.compRadius; }
        const p = toDiameter(physical), machine = p.map((v, i) => v + motion.physicalShift[i]);
        const rate = Math.max(.001, motion.rapid ? 6000 : [95, 99].includes(motion.feedMode) ? motion.feed * motion.rpm : motion.feed);
        // 事件块（尤其 M6）可以因刀长变化而改变刀尖坐标，但机械主轴没有轴进给。
        const length = distance(toPhysical(previous), physical), duration = motion.eventOnly ? .001 : motion.dwell !== undefined ? Math.max(0, motion.dwell) : motion.feedMode === 93 && !motion.rapid ? 60 / motion.feed / samples : length / rate * 60;
        points.push({ p, machine, programmed: motion.end.map((v, i) => v + motion.physicalShift[i] - motion.axisShift[i] - motion.workShift[i]),
          line: motion.line, program: motion.program, block: motion.block, rapid: motion.rapid, duration: Math.max(.001, duration),
          feed: motion.feed, rpm: motion.rpm, spindle: motion.spindle, coolant: motion.coolant, tool: motion.tool, toolRadius:motion.toolRadius, toolLength:motion.toolLength, modal: motion.modal,
          toolShape: motion.toolShape,
          ...(motion.toolChange ? { toolChange: { ...motion.toolChange } } : {}),
          ...(owner.skip ? { skip: true } : {}), ...(motion.threading ? { threading: true } : {}),
          ...(motion.threadAngle !== undefined ? { threadAngle: motion.threadAngle } : {}), ...(motion.threadTaper !== undefined ? { threadTaper: motion.threadTaper } : {}),
          ...(motion.threadPass !== undefined ? { threadPass: motion.threadPass } : {}), ...(motion.threadInfeed ? { threadInfeed: motion.threadInfeed } : {}),
          ...(motion.threadRetraction ? { threadRetraction: motion.threadRetraction } : {}), ...(motion.tapping ? { tapping: motion.tapping } : {}),
          ...(motion.boring !== undefined ? { boring: motion.boring } : {}), ...(motion.boringRetract ? { boringRetract: true } : {}),
          ...(motion.spindleOrientation ? { spindleOrientation: true } : {}), ...(motion.roughType !== undefined ? { roughType: motion.roughType } : {}),
          ...(motion.contourSegment !== undefined ? { contourSegment: motion.contourSegment } : {}),
          ...(sample === samples ? { blockEnd: index === motions.length - 1 || motions[index + 1].block !== motion.block } : {}),
          ...(motion.reference ? { reference: motion.reference } : {}), ...(motion.eventOnly || motion.dwell !== undefined ? { noCut: true } : {}) });
        previous = p;
      }
    }
    for (const b of blocks) { b.pointStart = -1; b.pointEnd = -1; }
    points.forEach((point, i) => { const b = blocks[point.block]; if (b) { if (b.pointStart === -1) b.pointStart = i; b.pointEnd = i; } });
    const common = Object.fromEntries(Object.entries(vars).filter(([key]) => Number(key) < 1000));
    return { points, blocks, issue: null, modal, variables: common, data: { ...data, variables: common }, totalSeconds: points.reduce((sum, p) => sum + p.duration, 0), executedBlocks: steps };
  } catch (error) {
    return { points: [], blocks: [], issue: `第 ${activeLine + 1} 行：${error.message}`, errorLine: activeLine, modal: defaultModal(system), variables: {}, data: options.data || defaults, totalSeconds: 0 };
  }
}
