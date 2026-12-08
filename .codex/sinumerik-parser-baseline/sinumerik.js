// 日期：2026-11-17；执行者：Codex。
// 840D sl 的轻量离线轨迹编译器：只实现本项目已验证的 ISO/NC 子集，
// 把 XYZ、配置的旋转轴和 M6 事件放进同一条可回放轨迹；不模拟未实现的 TCP/RTCP 转换。
import { toolAxisFromDmg75 } from './dmg75-kinematics.js';

const NUMBER = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[Ee][+-]?\\d+)?';
const AXES = ['X', 'Y', 'Z', 'A', 'B', 'C'];

export const SINUMERIK_PROFILE = Object.freeze({
  id: 'sinumerik-840dsl',
  name: 'SINUMERIK 840D sl',
  machineModelId: 'dmg75-sinumerik-5x',
  rotaryAxes: Object.freeze(['A', 'C']),
});

export function defaultSinumerikModal() {
  return {
    motion: 0, absolute: true, units: 21, plane: 17, feed: 800, rpm: 0,
    spindle: 0, coolant: false, tool: 1, pendingTool: null, workSystem: 54, feedUnits: 21,
    a: 0, b: 0, c: 0, tcp: false, workOffset: 54,
  };
}

function stripComments(line) {
  let text = String(line || '').replace(/;.*$/, '');
  let previous;
  do { previous = text; text = text.replace(/\([^()]*\)/g, ''); } while (text !== previous);
  return text.trim();
}

function numberAt(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`数值无效：${value}`);
  return parsed;
}

function wordsOf(line) {
  const words = {};
  const rest = line.replace(/T\s*=\s*"([^"]+)"/gi, (_match, value) => {
    const number = String(value).match(/^T?(\d+)$/i)?.[1];
    if (!number) throw new Error(`没有配置刀具名称 "${value}"`);
    words.T = Number(number);
    return '';
  });
  const regex = new RegExp(`([A-Z])\\s*=?\\s*(${NUMBER})`, 'gi');
  const remainder = rest.replace(regex, (_match, key, number) => {
    if (!'NGMXYZABCFSTO'.includes(key.toUpperCase())) throw new Error(`五轴预览未实现地址 ${key.toUpperCase()}`);
    words[key.toUpperCase()] = numberAt(number);
    return '';
  }).trim();
  if (remainder) throw new Error(`五轴预览未实现指令：${remainder}`);
  return words;
}

function gCodes(line) {
  return [...line.matchAll(new RegExp(`G\\s*(${NUMBER})`, 'gi'))].map(match => numberAt(match[1]));
}

function mCodes(line) {
  return [...line.matchAll(new RegExp(`M\\s*(\\d+)`, 'gi'))].map(match => Number(match[1]));
}

function distance(left, right) {
  return Math.hypot(...left.map((value, index) => value - right[index]));
}

function angularDistance(left, right) {
  return Math.abs(right - left);
}

export function interpretSinumerik(text, options = {}) {
  const modal = { ...defaultSinumerikModal(), ...(options.modal || {}) };
  const toolTableSize = Number.isInteger(options.toolTableSize) ? options.toolTableSize : 32;
  const start = Array.isArray(options.start) ? options.start.slice(0, 3) : [0, 0, 50];
  const current = [...start];
  const rotary = { A: Number(modal.a) || 0, B: Number(modal.b) || 0, C: Number(modal.c) || 0 };
  const lines = String(text || '').split(/\r?\n/);
  const points = [], blocks = [], diagnostics = [];
  let activeTool = modal.tool, pendingTool = modal.pendingTool, serial = 0, sourceLine = 0;
  const offsets = options.workOffsets || {};
  const tools = new Map();
  const toolGeometry = number => {
    if (!tools.has(number)) {
      const tool = options.tools?.[number] || {};
      // 一个刀号共享同一份编译快照，大程序回放时不逐点复制，也不依赖当前在位刀具。
      tools.set(number, Object.freeze({
        shape: tool.shape || (number === 2 ? 'ball' : 'flat'),
        radius: Number(tool.radius) || 0,
        cornerRadius: Number(tool.cornerRadius) || 0,
        ballRadius: Number(tool.ballRadius) || 0,
        taperAngle: Number.isFinite(Number(tool.taperAngle)) ? Number(tool.taperAngle) : 3,
        cuttingLength: Number(tool.cuttingLength) || 35,
        physicalLength: Number(tool.physicalLength) || 0,
      }));
    }
    return tools.get(number);
  };
  if (options.start) points.push({ p: [...current], rotary: { ...rotary }, machine: [...current, rotary.A, rotary.C],
    tool: activeTool, line: 0, block: -1, duration: 0, rapid: true, anchor: true, noCut: true });
  const emit = (line, raw, target, targetRotary, rapid, toolChange = null, events = []) => {
    const linear = distance(current, target), angular = Math.max(
      angularDistance(rotary.A, targetRotary.A),
      angularDistance(rotary.B, targetRotary.B),
      angularDistance(rotary.C, targetRotary.C),
    );
    const rate = rapid ? 6000 : Math.max(.001, Number(modal.feed) || 800);
    const duration = Math.max(.001, Math.max(linear / rate * 60, angular / 30));
    const block = { id: serial++, line, code: raw, start: [...current], events: [...events], tool: activeTool };
    if (toolChange) block.toolChange = toolChange;
    blocks.push(block);
    const geometry = toolGeometry(activeTool);
    points.push({ p: [...target], machine: [...target, targetRotary.A, targetRotary.C], programmed: [...target],
      rotary: { ...targetRotary }, toolAxis: toolAxisFromDmg75(targetRotary), line, block: block.id,
      rapid, duration, blockEnd: true, feed: modal.feed, rpm: modal.rpm, spindle: modal.spindle, coolant: modal.coolant,
      tool: activeTool, toolRadius: geometry.radius, toolShape: geometry.shape, toolLength: geometry.physicalLength, toolGeometry: geometry,
      modal: { ...modal, a: targetRotary.A, b: targetRotary.B, c: targetRotary.C, tool: activeTool, rotary: { ...targetRotary } },
      ...(toolChange ? { toolChange } : {}), noCut: rapid || !modal.spindle });
    current.splice(0, 3, ...target);
    Object.assign(rotary, targetRotary);
  };

  try {
    for (let index = 0; index < lines.length; index++) {
      sourceLine = index + 1;
      const raw = lines[index];
      let code = stripComments(raw);
      if (!code || code === '%' || /^%_N_\w+_MPF$/i.test(code)) continue;
      if (code.startsWith('/')) { if (options.blockSkip) continue; code = code.slice(1).trim(); }
      if (/\b(?:TRAORI|CYCLE800)\b/i.test(code)) throw new Error('当前五轴预览未实现 TRAORI/CYCLE800 的 TCP/RTCP 坐标变换');
      code = code.replace(/\bTRAFOOF\b/gi, '');
      const gs = gCodes(code), ms = mCodes(code), words = wordsOf(code);
      for (const g of gs) {
        if ([20, 21, 700, 710].includes(g)) modal.feedUnits = [20, 700].includes(g) ? 20 : 21;
        if ([20, 70, 700].includes(g)) modal.units = 20;
        else if ([21, 71, 710].includes(g)) modal.units = 21;
        else if (g >= 54 && g <= 57 && Number.isInteger(g)) modal.workSystem = modal.workOffset = g;
        else if (![0, 1, 17, 40, 49, 90, 91, 94].includes(g)) throw new Error(`五轴预览未实现 G${g}`);
      }
      const factor = modal.units === 20 ? 25.4 : 1;
      if (gs.includes(90)) modal.absolute = true;
      if (gs.includes(91)) modal.absolute = false;
      if (gs.some(value => [0, 1].includes(value))) modal.motion = gs.find(value => [0, 1].includes(value));
      if (words.F !== undefined) { if (words.F <= 0) throw new Error('进给 F 必须大于零'); modal.feed = words.F * (modal.feedUnits === 20 ? 25.4 : 1); }
      if (words.S !== undefined) { if (words.S < 0) throw new Error('主轴 S 不能为负'); modal.rpm = words.S; }

      const events = [];
      let toolChange = null;
      if (words.T !== undefined) {
        pendingTool = words.T;
        if (!Number.isInteger(pendingTool) || pendingTool < 1 || pendingTool > toolTableSize) throw new Error(`T 刀号范围 1–${toolTableSize}`);
        modal.pendingTool = pendingTool;
      }
      if (ms.includes(6)) {
        const nextTool = pendingTool ?? activeTool;
        if (!Number.isInteger(nextTool) || nextTool < 1 || nextTool > toolTableSize) throw new Error(`T 刀号范围 1–${toolTableSize}`);
        if (nextTool !== activeTool) {
          events.push({ type: 'tool', tool: nextTool });
          toolChange = { fromTool: activeTool, toTool: nextTool };
          // 换刀时固定主轴接口。新刀伸出量的增量只改变刀尖的 Z 位置。
          current[2] -= (Number(options.tools?.[nextTool]?.physicalLength) || 0)
            - (Number(options.tools?.[activeTool]?.physicalLength) || 0);
          activeTool = nextTool; modal.tool = activeTool;
          modal.spindle = 0; modal.coolant = false;
          events.push({ type: 'spindle', value: 0 }, { type: 'coolant', value: false });
        }
        pendingTool = modal.pendingTool = null;
      }
      for (const m of ms) {
        if ([3, 4, 5].includes(m)) { modal.spindle = m === 5 ? 0 : m === 3 ? 1 : -1; events.push({ type: 'spindle', value: modal.spindle }); }
        else if ([7, 8, 9].includes(m)) { modal.coolant = m !== 9; events.push({ type: 'coolant', value: modal.coolant }); }
        else if ([0, 1].includes(m)) events.push({ type: 'stop', optional: m === 1 });
        else if (m === 30 || m === 2) { events.push({ type: 'end' }); modal.spindle = 0; modal.coolant = false; }
        else if (m !== 6) throw new Error(`五轴预览未实现 M${m}`);
      }
      const hasAxis = AXES.some(axis => words[axis] !== undefined);
      if (!hasAxis && !events.length) continue;
      const target = [...current], targetRotary = { ...rotary };
      for (const [axis, position] of [['X', 0], ['Y', 1], ['Z', 2]]) {
        if (words[axis] === undefined) continue;
        target[position] = (modal.absolute ? Number(offsets[modal.workSystem]?.[position]) || 0 : target[position]) + words[axis] * factor;
      }
      for (const axis of ['A', 'B', 'C']) if (words[axis] !== undefined) {
        if (options.rotaryAxes && !options.rotaryAxes.includes(axis) && Math.abs(words[axis]) > 1e-9) {
          throw new Error(`${axis} 轴未配置在当前机床运动链中`);
        }
        targetRotary[axis] = (modal.absolute ? 0 : targetRotary[axis]) + words[axis];
        const limit = options.rotaryLimits?.[axis];
        if (limit && (targetRotary[axis] < limit.min || targetRotary[axis] > limit.max)) {
          throw new Error(`${axis} 轴 ${targetRotary[axis]}° 超出显示配置范围 ${limit.min}…${limit.max}°`);
        }
      }
      if (hasAxis || events.length || toolChange) emit(index, raw, target, targetRotary, modal.motion === 0, toolChange, events);
      if (ms.includes(30) || ms.includes(2)) break;
    }
    modal.tool = activeTool;
    modal.pendingTool = pendingTool;
    Object.assign(modal, { a: rotary.A, b: rotary.B, c: rotary.C });
    return { points, blocks, issue: null, diagnostics, modal, controllerProfile: SINUMERIK_PROFILE.id,
      machineModelId: SINUMERIK_PROFILE.machineModelId, totalSeconds: points.reduce((sum, point) => sum + point.duration, 0) };
  } catch (error) {
    return { points: [], blocks: [], issue: `第 ${sourceLine} 行：${error.message}`, errorLine: sourceLine - 1, diagnostics, modal,
      controllerProfile: SINUMERIK_PROFILE.id, machineModelId: SINUMERIK_PROFILE.machineModelId, totalSeconds: 0 };
  }
}

export const sinumerikPreview = interpretSinumerik;
