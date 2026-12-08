import { MachineScene } from './scene.js';
import { linearPreview, turningProgram, escapeHtml, defaultControllerData, defaultModal } from './program.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
// 只转换尚未由 Lucide 处理的占位节点，避免菜单重绘时反复销毁并重建整个 SVG 树。
const icons = () => {
  const pending = document.querySelector('[data-lucide]:not(svg)');
  if (!pending || !window.lucide) return;
  window.lucide.createIcons({ attrs: { 'aria-hidden': 'true' } });
  document.querySelectorAll('svg[data-lucide]').forEach(svg => svg.removeAttribute('data-lucide'));
};
const settingsKey = 'bo-cnc-studio-settings-v2';
const defaultSettings = { stock: [120, 100, 30], turnStock: [80, 160], tool: 1, material: '铝合金', shadows: true };
let settings;
try { settings = { ...defaultSettings, ...JSON.parse(localStorage.getItem(settingsKey) || '{}') }; }
catch { settings = { ...defaultSettings }; }
const state = { system: 'mill', running: false, progress: 0, speed: 100, rapidOverride: 100, single: false, dryRun: false, machineLock: false, blockSkip: false, elapsed: 0, points: [], sourcePoints: [], text: '', name: 'EX10.cnc', coordinate: 'work', loaded: false, issue: null, manual: false, manualPosition: [0, 0, 50], controlMode: 'AUTO', jogStep: 1, cncScreen: 'POS', positionPage: 'absolute', zeroPosition: [0, 0, 0], workOffset: [0, 0, 0], spindleOn: false, spindleDirection: 1, spindleOverride: 100, coolantOn: false, workLightOn: false, machinePower: true, servoReady: true, mdiBuffer: '', searchBuffer: '', searchLine: null, editBuffer: '', editLine: 0, editAction: 'INSERT', mdiReturn: null, emergencyStop: false, alarm: '', soundEnabled: true, soundVolume: 65, controllerToolFocus: false };
const programs = {};
// 每套控制器独立保存偏置、刀具与公共宏变量，断电后工件数据仍保留。
const controllerStorageKey = 'bo-cnc-controller-data-v1';
let controllerStore;
try { controllerStore = JSON.parse(localStorage.getItem(controllerStorageKey) || '{}'); } catch { controllerStore = {}; }
Object.assign(state, { controllerData: defaultControllerData(), modal: defaultModal(), referenced: [false, false, false],
  blocks: [], compiled: null, executionPrepared: false, optionalStop: false, resetRequired: false, executedBlock: -1,
  machinePower: false, servoReady: false, manual: true, offsetPage: 'work', selectedWork: 54, selectedTool: 1 });
state.auxOverride = {};
let toastTimeout;
let scene;
let systemGeneration = 0;
let measurementStart = null;
let jogTimer = null;
let machineAudio = null;
let lastMotionTime = -Infinity;
let lastCutTime = -Infinity;
function stopJog() { clearInterval(jogTimer); jogTimer = null; }

function ensureMachineAudio() {
  if (machineAudio) { machineAudio.context.resume().catch(() => {}); return machineAudio; }
  if (!state.soundEnabled) return null;
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return null;
  try {
    const context = new AudioContext();
    const master = context.createGain(); master.gain.value = .11;
    const analyser = context.createAnalyser(); analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0;
    master.connect(analyser).connect(context.destination);
    const spindle = context.createOscillator(); spindle.type = 'sawtooth';
    const spindleGain = context.createGain(); spindleGain.gain.value = 0; spindle.connect(spindleGain).connect(master); spindle.start();
    const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * .55;
    const cutter = context.createBufferSource(); cutter.buffer = buffer; cutter.loop = true;
    const filter = context.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = 1250; filter.Q.value = .7;
    const cuttingGain = context.createGain(); cuttingGain.gain.value = 0; cutter.connect(filter).connect(cuttingGain).connect(master); cutter.start();
    const coolant = context.createOscillator(); coolant.type = 'triangle'; coolant.frequency.value = 95;
    const coolantGain = context.createGain(); coolantGain.gain.value = 0; coolant.connect(coolantGain).connect(master); coolant.start();
    const feed = context.createOscillator(); feed.type = 'triangle'; feed.frequency.value = 48;
    const feedGain = context.createGain(); feedGain.gain.value = 0; feed.connect(feedGain).connect(master); feed.start();
    machineAudio = { context, master, analyser, spindle, spindleGain, cuttingGain, coolantGain, feed, feedGain };
    context.resume().catch(() => {});
    syncMachineAudio();
  } catch { machineAudio = null; }
  return machineAudio;
}

function syncMachineAudio() {
  const audio = machineAudio;
  if (!audio) return;
  const { context } = audio;
  const now = context.currentTime;
  const rpm = Math.max(0, Number(state.commandRpm || state.modal.rpm || 800)) * state.spindleOverride / 100;
  const count = Math.max(1, state.points.length - 1);
  const next = state.points[Math.min(state.points.length - 1, Math.floor(state.progress * count) + 1)];
  const enabled = state.soundEnabled && state.soundVolume > 0 && !document.hidden;
  // 只在目标发生变化时安排包络，避免每帧重新安排同一过渡。
  audio.targets ??= new Map();
  const target = (parameter, value, transition) => {
    if (audio.targets.get(parameter) === value) return;
    audio.targets.set(parameter, value);
    parameter.setTargetAtTime(value, now, transition);
  };
  target(audio.master.gain, enabled ? state.soundVolume / 100 * .12 : 0, .06);
  target(audio.spindle.frequency, 55 + Math.sqrt(rpm) * 4.2, .05);
  target(audio.spindleGain.gain, enabled && state.spindleOn ? .06 : 0, .06);
  target(audio.cuttingGain.gain, enabled && !state.dryRun && !!scene?.cuttingActive ? .13 : 0, .035);
  target(audio.coolantGain.gain, enabled && state.coolantOn ? .035 : 0, .1);
  target(audio.feed.frequency, next?.rapid ? 78 : 43, .06);
  target(audio.feedGain.gain, enabled && state.machinePower && state.servoReady && !state.machineLock && performance.now() - lastMotionTime < 140 ? .025 : 0, .06);
}

function saveControllerData() {
  controllerStore[state.system] = state.controllerData;
  localStorage.setItem(controllerStorageKey, JSON.stringify(controllerStore));
}

function compile(text = state.text, options = {}) {
  return linearPreview(text, state.system, { data: state.controllerData, programs:state.controllerData.programs || {}, blockSkip: state.blockSkip, ...options });
}

function currentMachinePosition() {
  const tip = currentPosition();
  const tool = state.controllerData.tools[state.modal.tool] || {};
  const shift = state.system === 'mill' ? [0, 0, tool.physicalLength || 0] : [tool.physicalX || 0, 0, tool.physicalZ || 0];
  return tip.map((v, i) => v + shift[i]);
}

function activeCompensation() {
  const m = state.modal, tools = state.controllerData.tools;
  if (state.system === 'mill') return [0, 0, m.lengthMode === 49 ? 0 : (m.lengthMode === 43 ? 1 : -1) * ((tools[m.h]?.length || 0) + (tools[m.h]?.lengthWear || 0))];
  const t = tools[m.offset] || {};
  return [m.offset ? (t.geometryX || 0) + (t.wearX || 0) : 0, 0, m.offset ? (t.geometryZ || 0) + (t.wearZ || 0) : 0];
}

function invalidateExecution() { state.executionPrepared = false; state.compiled = null; }

function motionReady(requireReference = true) {
  const axes = state.system === 'mill' ? [0, 1, 2] : [0, 2];
  const error = !state.machinePower ? '请先接通机床电源' : state.emergencyStop ? '请释放急停并按复位' : state.resetRequired ? '请按复位清除启动/急停状态' : !state.servoReady ? '请使能伺服' : requireReference && axes.some(i => !state.referenced[i]) ? '请在 REF 模式完成各轴回参考点' : requireReference && scene.doorOpen ? '请关闭舱门后循环启动' : '';
  if (error) { toast(error); return false; }
  return true;
}

function applyExecutionState(point) {
  if (!point || point.anchor) return;
  const block = state.blocks[point.block];
  if (block && state.executedBlock !== block.id) {
    state.executedBlock = block.id;
    if (block.data) state.controllerData = { ...block.data, variables: Object.fromEntries(Object.entries(block.variables || {}).filter(([key]) => Number(key) < 1000)) };
    // 面板干预保持到下一条明确的 M 指令，避免恢复插补时重新启动已手动停止的主轴。
    if (block.events.some(event => ['spindle', 'end'].includes(event.type))) delete state.auxOverride.spindle;
    if (block.events.some(event => ['coolant', 'end'].includes(event.type))) delete state.auxOverride.coolant;
  }
  point.commandSpindle ??= point.spindle;
  point.commandCoolant ??= point.coolant;
  point.spindle = state.auxOverride.spindle ?? point.commandSpindle;
  point.coolant = state.auxOverride.coolant ?? point.commandCoolant;
  state.spindleOn = !!point.spindle;
  state.spindleDirection = point.spindle || state.spindleDirection;
  if (point.modal) state.modal = { ...point.modal, spindle: point.spindle, coolant: point.coolant };
  state.commandRpm = point.rpm || state.modal.rpm;
  state.coolantOn = !!point.coolant;
  scene.setSpindleDirection(state.spindleDirection);
  scene.setSpindleSpeed(state.commandRpm * state.spindleOverride / 100);
  scene.setSpindleRunning(state.spindleOn);
  scene.setCoolant(state.coolantOn);
  const visualKey = `${state.system}:${point.tool}:${point.toolRadius}:${point.toolLength}`;
  if (state.visualToolKey !== visualKey) {
    const tool = state.controllerData.tools[point.tool] || {};
    scene.makeTool(point.tool, { ...tool, radius:point.toolRadius, physicalLength:point.toolLength });
    state.visualToolKey = visualKey;
  }
}

function prepareExecution(text = state.text, mdi = false) {
  const result = compile(text, { start: currentPosition(), events: true, modal: state.modal });
  if (result.issue) { state.alarm = result.issue; state.cncScreen = 'ALARM'; toast(result.issue); renderCNCscreen(); return false; }
  if (mdi) state.mdiReturn = { points: state.points, blocks: state.blocks };
  state.compiled = result; state.blocks = result.blocks; state.points = result.points;
  state.progress = 0; state.elapsed = 0; state.manual = false; state.executedBlock = -1;
  state.executionPrepared = true; scene.setPath(state.points); updateCoordinates(); return true;
}

function cycleStart() {
  if (!motionReady()) return;
  if (!['AUTO', 'MDI'].includes(state.controlMode)) { toast('循环启动需要 AUTO 或 MDI 模式'); return; }
  if (state.controlMode === 'MDI') { runMdiBlock(); return; }
  if (state.progress >= 1) invalidateExecution();
  if (!state.executionPrepared && !prepareExecution()) return;
  setRunning(true);
}

function currentPosition() {
  if (state.machineLock && state.lockedPosition) return [...state.lockedPosition];
  if (state.manual || !state.points.length) return [...state.manualPosition];
  const index = state.progress * (state.points.length - 1);
  const previous = state.points[Math.floor(index)].p;
  const next = state.points[Math.min(Math.ceil(index), state.points.length - 1)].p;
  const blend = index - Math.floor(index);
  return previous.map((value, axis) => value + (next[axis] - value) * blend);
}

function toast(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => $('#toast').classList.remove('visible'), 4200);
}

function persist() {
  localStorage.setItem(settingsKey, JSON.stringify(settings));
  updateConfiguration();
}

function updateConfiguration() {
  const toolNames = ['平底立铣刀', '球头立铣刀', '圆角立铣刀'];
  const diameters = [10, 6, 12];
  const i = settings.tool - 1;
  $('#stock-summary').textContent = state.system === 'mill' ? `${settings.material} · ${settings.stock.join(' × ')}` : `${settings.material} · Ø ${settings.turnStock.join(' × ')}`;
  $('#tool-summary').textContent = state.system === 'mill' ? `T0${settings.tool} · Ø ${diameters[i]} ${toolNames[i]}` : 'T01 · 外圆车刀';
  $('.tool-number').textContent = `T0${state.system === 'turn' ? 1 : settings.tool}`;
  $('#tool-name').textContent = state.system === 'mill' ? toolNames[i] : '外圆车刀';
  $('#tool-dimensions').textContent = state.system === 'mill' ? `直径 ${diameters[i]} mm · 4 刃` : '刀尖半径 0.8 mm · 右手刀';
  $('#tool-radius').innerHTML = `${(state.system === 'mill' ? diameters[i] / 2 : .8).toFixed(3)} <small>mm</small>`;
  $('#tool-id').textContent = `T0${state.system === 'turn' ? 1 : settings.tool}`;
  $('.cutter-illustration').classList.toggle('turning', state.system === 'turn');
  if (scene) {
    const finishes = { '铝合金': [0xbac5cf, .75, .34], '钢': [0x82929e, .85, .3], '工程塑料': [0xd5d2c8, .05, .6] };
    const [color, metalness, roughness] = finishes[settings.material] || finishes['铝合金'];
    scene.materials.stock.color.set(color);
    Object.assign(scene.materials.stock, { metalness, roughness });
  }
}

function renderCode() {
  const lines = state.text.split(/\r?\n/);
  // 代码卡只显示当前位置附近，完整文件在编辑面板中可读写。
  const pointIndex = Math.floor(state.progress * Math.max(0, state.points.length - 1));
  const currentLine = state.points[pointIndex]?.line || 0;
  const start = Math.max(0, currentLine - 4);
  $('#code-window').innerHTML = lines.slice(start, start + 11).map((line, offset) => {
    const index = start + offset;
    const html = escapeHtml(line).replace(/\b(G\d+(?:\.\d+)?)/g, '<span class="gcode">$1</span>').replace(/\b(M\d+)/g, '<span class="mcode">$1</span>');
    return `<div class="code-line ${index === currentLine ? 'current' : ''}" data-line="${index}"><span>${String(index + 1).padStart(3, '0')}</span><code>${html || ' '}</code></div>`;
  }).join('');
  $('#line-label').textContent = `${state.running ? '回放' : '就绪'} · 第 ${currentLine + 1} 行`;
  $('#program-name').textContent = state.name;
  const baseMeta = state.name === 'EX10.cnc'
    ? '标准三轴加工样例'
    : (state.system === 'turn' && state.name === 'TURNING.cnc' ? '车削界面演示轨迹' : `${lines.length} 行 · 本地程序`);
  const cutting = scene?.inspectMaterialRemoval();
  const cutMeta = !cutting?.stockFitsPath
    ? '· 刀路超出毛坯'
    : cutting?.maxDepthMm > .05
      ? `· 已去料 ${cutting.maxDepthMm.toFixed(1)} mm`
      : state.name === 'EX10.cnc'
        ? '· 刀路未进入毛坯'
        : '· 待切削';
  $('#program-meta').textContent = `${baseMeta} ${cutMeta}`;
  if ($('#cnc-screen-content')) renderCNCscreen();
}

function renderCNCscreen() {
  syncMachineAudio();
  const target = $('#cnc-screen-content');
  if (!target) return;
  if ($('#cnc-sound')) {
    $('#cnc-sound').setAttribute('aria-pressed', state.soundEnabled);
    $('#cnc-sound span').textContent = state.soundEnabled ? '声音 ON' : '声音 OFF';
  }
  if ($('#cnc-volume')) {
    $('#cnc-volume').value = String(state.soundVolume);
    $('#cnc-volume').nextElementSibling.textContent = `${state.soundVolume}%`;
  }
  if ($('#cnc-tool-view')) {
    $('#cnc-tool-view').setAttribute('aria-pressed', state.controllerToolFocus);
    $('#cnc-tool-view span').textContent = state.controllerToolFocus ? '整机视图' : '刀尖近景';
  }
  const position = currentMachinePosition();
  const axisLabels = state.system === 'mill' ? ['X', 'Y', 'Z'] : ['X', 'Z'];
  const axisIndexes = state.system === 'mill' ? [0, 1, 2] : [0, 2];
  $('#cnc-live-axes').textContent = axisLabels.map((axis, index) => `${axis} ${position[axisIndexes[index]].toFixed(3)}`).join('  ·  ');
  $('#cnc-live-motion').textContent = scene.cuttingActive ? '切削中' : state.spindleOn ? `主轴 ${Math.round(scene.spindleRpm)} rpm` : state.running ? '轴移动' : '主轴停止';
  const offset = state.controllerData.workOffsets[state.modal.workSystem].map((v,i) => v + (state.modal.localShift?.[i] || 0));
  const compensation = activeCompensation();
  const axisValues = axisIndexes.map(index => position[index] - offset[index] - compensation[index]);
  const relativeValues = axisIndexes.map(index => position[index] - state.zeroPosition[index]);
  const currentPoint = Math.floor(state.progress * Math.max(0, state.points.length - 1));
  const currentLine = state.points[currentPoint]?.line || 0;
  const programLines = state.text.split(/\r?\n/);
  const programFocus = state.controlMode === 'EDIT' ? state.editLine : state.controlMode === 'AUTO' && state.searchLine !== null ? state.searchLine : currentLine;
  const programStart = Math.max(0, programFocus - 4);
  const activeRpm = Math.round((state.commandRpm || state.modal.rpm) * state.spindleOverride / 100);
  const payload = {
    POS: `<div class="cnc-position-pages">${[['absolute', '绝对', 'target'], ['relative', '相对', 'move-diagonal'], ['machine', '机械', 'navigation']].map(([page, label, icon]) => `<button class="cnc-position-page ${state.positionPage === page ? 'selected' : ''}" data-position-page="${page}"><i data-lucide="${icon}"></i>${label}</button>`).join('')}</div><div class="cnc-coordinate-head"><span>轴</span><span>坐标值 mm</span><span>零点偏移</span></div>${axisLabels.map(axis => `<div class="cnc-coordinate-row"><strong>${axis}</strong><span data-position-value="${axis}">0.000</span><span data-zero-value="${axis}">0.000</span></div>`).join('')}<div class="cnc-screen-footer"><span>G${state.modal.workSystem}</span><span id="cnc-feed-status">F ${state.speed}%</span><span id="cnc-rpm-status">S ${activeRpm}</span><span>T${String(state.modal.tool).padStart(2,'0')}</span></div>`,
    PROG: `<div class="cnc-program-heading"><span>${escapeHtml(state.name)}</span><span>${programLines.length} 行 · ${state.editAction}</span></div><pre class="cnc-program-screen">${programLines.slice(programStart, programStart + 8).map((line, index) => { const lineIndex = programStart + index; const selected = state.controlMode === 'EDIT' ? lineIndex === state.editLine : state.controlMode === 'AUTO' && lineIndex === state.searchLine; return `<button class="cnc-program-line ${selected ? 'selected' : ''}" data-edit-line="${lineIndex}">${String(lineIndex + 1).padStart(4, '0')} ${escapeHtml(line) || ' '}</button>`; }).join('')}</pre><div class="cnc-editor-buffer"><span>${state.controlMode === 'AUTO' ? '搜索缓冲' : '待输入'}</span><code>${escapeHtml(state.controlMode === 'EDIT' ? state.editBuffer : state.controlMode === 'AUTO' ? state.searchBuffer : state.mdiBuffer) || '—'}</code></div>`,
    OFFSET: offsetScreen(),
    MACRO: `<div class="cnc-program-heading"><span>公共/局部宏变量</span><span>变量立即用于下一次解释</span></div><form id="macro-form" class="cnc-data-form"><label>变量号<input id="macro-number" type="number" min="1" max="999" value="100"></label><label>数值<input id="macro-value" type="number" step="any" value="0"></label><button type="submit"><i data-lucide="save"></i>写入变量</button></form><div class="macro-values">${[...new Set([1, 2, 3, 100, 101, 500, ...Object.keys(state.controllerData.variables).map(Number)])].sort((a,b) => a-b).slice(0, 50).map(n => `<div><b>#${n}</b><span>${state.controllerData.variables[n] ?? '空'}</span></div>`).join('')}</div>`,
    SYSTEM: `<div class="cnc-system-screen"><div><span>系统型号</span><strong>FANUC Series 0i-${state.system === 'mill' ? 'M' : 'T'}</strong></div><div><span>工作方式</span><strong>${state.controlMode === 'AUTO' ? 'MEM' : state.controlMode}</strong></div><div><span>轴伺服</span><strong>${state.servoReady ? 'READY' : 'OFF'}</strong></div><div><span>机床电源</span><strong>${state.machinePower ? 'ON' : 'OFF'}</strong></div><div><span>运行状态</span><strong>${state.emergencyStop ? '急停' : state.running ? '循环运行' : state.mdiReturn ? 'MDI暂停' : '就绪'}</strong></div><div><span>附加状态</span><strong>${[state.dryRun && '空运行', state.machineLock && '机床锁定', state.blockSkip && '跳段'].filter(Boolean).join(' · ') || '无'}</strong></div></div>`,
    MESSAGE: `<div class="cnc-system-screen"><div><span>当前程序</span><strong>${escapeHtml(state.name)}</strong></div><div><span>运行方式</span><strong>${state.controlMode === 'AUTO' ? 'MEM' : state.controlMode}</strong></div><div><span>程序行</span><strong>N${String(currentLine + 1).padStart(4, '0')}</strong></div><div><span>消息</span><strong>${state.alarm ? '报警待复位' : state.running ? '循环加工中' : '无未读消息'}</strong></div><div><span>进给 / 快移</span><strong>F ${state.speed}% / ${state.rapidOverride}%</strong></div><div><span>主轴</span><strong>${state.spindleOn ? `${state.spindleDirection > 0 ? '正转' : '反转'} · ${activeRpm} rpm` : '停止'}</strong></div></div>`,
    ALARM: `<div class="cnc-alarm-screen"><i data-lucide="${state.alarm ? 'triangle-alert' : 'circle-check'}"></i><div><strong>${state.alarm ? escapeHtml(state.alarm) : '无活动报警'}</strong><span>${state.alarm ? (state.emergencyStop ? '释放急停后按复位，并重新使能伺服。' : '检查状态并按复位清除提示。') : '机床及伺服状态正常。'}</span></div><button id="cnc-alarm-reset" aria-label="复位报警"><i data-lucide="rotate-ccw"></i><span>复位报警</span></button></div>`,
  };
  const screenKey = JSON.stringify([
    state.system, state.cncScreen, state.positionPage, state.controlMode, state.name,
    state.text.length, ['PROG', 'MESSAGE'].includes(state.cncScreen) ? (state.controlMode === 'EDIT' ? state.editLine : currentLine) : null,
    state.controlMode === 'EDIT' ? state.editBuffer : state.controlMode === 'AUTO' ? state.searchBuffer : state.mdiBuffer, state.searchLine, state.editAction,
    state.alarm, state.emergencyStop, state.running, state.mdiReturn !== null,
    state.machinePower, state.servoReady, state.dryRun, state.machineLock, state.blockSkip,
    state.spindleOn, state.spindleDirection, state.speed, state.rapidOverride, activeRpm,
    JSON.stringify(state.workOffset), state.offsetPage, state.selectedWork, state.selectedTool,
    state.cncScreen === 'OFFSET' ? JSON.stringify(state.controllerData) : null,
    state.cncScreen === 'MACRO' ? JSON.stringify(state.controllerData.variables) : null,
  ]);
  const screenChanged = target.dataset.renderKey !== screenKey;
  if (screenChanged) {
    target.innerHTML = payload[state.cncScreen] || payload.POS;
    target.dataset.renderKey = screenKey;
    $('#cnc-alarm-reset')?.addEventListener('click', reset);
    $$('[data-edit-line]').forEach(button => button.onclick = () => {
      const lineIndex = Number(button.dataset.editLine);
      if (state.controlMode === 'EDIT') state.editLine = lineIndex;
      else if (state.controlMode === 'AUTO') { state.searchLine = lineIndex; state.searchBuffer = `N${String(lineIndex + 1).padStart(4, '0')}`; }
      renderCNCscreen();
    });
    $$('[data-position-page]').forEach(button => button.onclick = () => { state.positionPage = button.dataset.positionPage; renderCNCscreen(); });
    if (state.cncScreen === 'POS' || state.cncScreen === 'ALARM') icons();
  }
  if (state.cncScreen === 'POS') {
    axisLabels.forEach((axis, index) => {
      const absolute = state.positionPage === 'relative' ? relativeValues[index] : state.positionPage === 'absolute' ? axisValues[index] : position[axisIndexes[index]];
      target.querySelector(`[data-position-value="${axis}"]`).textContent = absolute.toFixed(3);
      target.querySelector(`[data-zero-value="${axis}"]`).textContent = (state.positionPage === 'relative' ? state.zeroPosition[axisIndexes[index]] : state.positionPage === 'absolute' ? offset[axisIndexes[index]] : 0).toFixed(3);
    });
    $('#cnc-feed-status').textContent = `F ${state.speed}%`;
    $('#cnc-rpm-status').textContent = `S ${activeRpm}`;
  }
  $$('[data-position-page]').forEach(button => button.classList.toggle('selected', button.dataset.positionPage === state.positionPage));
  $$('.cnc-screen-tab').forEach(button => button.classList.toggle('selected', button.dataset.screen === state.cncScreen));
  $$('.cnc-mode-key').forEach(button => button.classList.toggle('selected', button.dataset.mode === state.controlMode));
  $('#cnc-mode-indicator').textContent = state.controlMode === 'AUTO' ? 'MEM' : state.controlMode;
  $('#cnc-message').textContent = state.alarm || (state.running ? '程序运行中' : !state.machinePower ? '机床电源 OFF' : !state.servoReady ? '等待伺服使能' : (state.system === 'mill' ? [0,1,2] : [0,2]).some(i => !state.referenced[i]) ? '请回参考点' : '就绪');
  $('#cnc-message').classList.toggle('alarm', !!state.alarm);
  $('#cnc-spindle').setAttribute('aria-pressed', state.spindleOn);
  $('#door-toggle').setAttribute('aria-pressed', scene.doorOpen);
  $('#cnc-estop').setAttribute('aria-pressed', state.emergencyStop);
  $('#cnc-power').setAttribute('aria-pressed', state.machinePower);
  $('#cnc-servo').setAttribute('aria-pressed', state.servoReady);
  $('#cnc-spindle').setAttribute('aria-pressed', state.spindleOn);
  $('#cnc-coolant').setAttribute('aria-pressed', state.coolantOn);
  $('#cnc-worklight').setAttribute('aria-pressed', state.workLightOn);
  for (const [id, active] of [['cnc-single', state.single], ['cnc-dry-run', state.dryRun], ['cnc-machine-lock', state.machineLock], ['cnc-block-skip', state.blockSkip]]) $(`#${id}`).setAttribute('aria-pressed', active);
  $('#cnc-cycle-start').disabled = state.emergencyStop || !state.machinePower || !state.servoReady || state.resetRequired || !['AUTO', 'MDI'].includes(state.controlMode);
  $('#cnc-cycle-start span').textContent = state.controlMode === 'MDI' ? (state.mdiReturn ? '继续执行' : '执行单段') : '循环启动';
  $('#cnc-stop').disabled = !state.running;
  $('#cnc-estop b').textContent = state.emergencyStop ? '释放急停' : '急停';
  $('#cnc-estop').setAttribute('aria-label', state.emergencyStop ? '释放急停' : '急停');
  $('#cnc-home').disabled = state.controlMode !== 'REF';
  if ($('#cnc-reference-status')) $('#cnc-reference-status').innerHTML = axisLabels.map((axis, i) => `<span class="${state.referenced[axisIndexes[i]] ? 'ready' : ''}">${axis} ${state.referenced[axisIndexes[i]] ? '已回零' : '未回零'}</span>`).join('');
  if ($('#cnc-optional-stop')) $('#cnc-optional-stop').setAttribute('aria-pressed', state.optionalStop);
  $('#mdi-clear').disabled = state.running || !['EDIT', 'MDI', 'AUTO'].includes(state.controlMode);
  $('#cnc-set-zero').disabled = state.running;
  $('#cnc-zero-relative').disabled = state.running;
  $('#cnc-spindle span').textContent = state.spindleOn ? `停止主轴 (${state.spindleDirection > 0 ? '正转' : '反转'})` : '主轴停止';
  $('#cnc-spindle-direction').setAttribute('aria-pressed', state.spindleDirection < 0);
  $('#cnc-power span').textContent = state.machinePower ? '机床电源 ON' : '机床电源 OFF';
  $('#cnc-servo span').textContent = state.servoReady ? '伺服 READY' : '伺服 OFF';
  $('#cnc-coolant span').textContent = state.coolantOn ? '冷却液开' : '冷却液关';
  $('#cnc-worklight span').textContent = state.workLightOn ? '工作灯开' : '工作灯关';
  $('#cnc-stop').disabled = !state.running;
  $$('[data-jog]').forEach(button => { button.disabled = (!state.machinePower || !state.servoReady || state.emergencyStop || state.running) || !['JOG','HANDLE','REF'].includes(state.controlMode); });
  const entryBuffer = state.controlMode === 'EDIT' ? state.editBuffer : state.controlMode === 'AUTO' ? state.searchBuffer : state.mdiBuffer;
  $('#mdi-input').value = entryBuffer;
  $('#mdi-input').setAttribute('aria-label', state.controlMode === 'EDIT' ? `编辑第 ${state.editLine + 1} 行 NC 程序` : state.controlMode === 'AUTO' ? '搜索 NC 程序行' : 'MDI 单段输入');
  $('#mdi-input').disabled = state.running || !['EDIT', 'MDI', 'AUTO'].includes(state.controlMode);
  $('#mdi-input').previousElementSibling.textContent = state.controlMode === 'EDIT' ? `N${String(state.editLine + 1).padStart(4, '0')}` : state.controlMode === 'AUTO' ? 'SRCH' : 'MDI';
  $$('[data-key]').forEach(button => { button.disabled = state.running || !['EDIT', 'MDI', 'AUTO'].includes(state.controlMode); });
  $$('[data-action]').forEach(button => {
    const action = button.dataset.action;
    button.disabled = state.running || (action === 'insert' || action === 'alter' ? state.controlMode !== 'EDIT' : !['EDIT', 'MDI', 'AUTO'].includes(state.controlMode));
  });
  $('#feed-override').value = String(state.speed);
  $('#feed-override-value').textContent = `${state.speed}%`;
  $('#spindle-override').value = String(state.spindleOverride);
  $('#spindle-override-value').textContent = `${activeRpm} rpm`;
  $('#rapid-override').value = String(state.rapidOverride);
  $('#rapid-override-value').textContent = `${state.rapidOverride}%`;
  $('#cnc-console-status').textContent = state.alarm || (state.running ? 'CYCLE RUN' : state.servoReady ? 'SERVO READY' : 'SERVO OFF');
  $('#cnc-console-status').classList.toggle('alarm', !!state.alarm);
  bindOffsetInputs();
  icons();
}

function offsetScreen() {
  const axes = state.system === 'mill' ? [0, 1, 2] : [0, 2];
  const data = state.controllerData;
  if (!data.tools[state.selectedTool]) data.tools[state.selectedTool] = { ...defaultControllerData(state.system).tools[1], radius:0 };
  const tool = data.tools[state.selectedTool];
  const fields = state.system === 'mill' ? [['length','长度几何 H'],['lengthWear','长度磨损'],['radius','刀具半径 D'],['radiusWear','半径磨损'],['physicalLength','实际刀长差（基准刀=0）']] : [['geometryX','X 几何（直径）'],['geometryZ','Z 几何'],['wearX','X 磨损（直径）'],['wearZ','Z 磨损'],['radius','刀尖半径'],['radiusWear','刀尖磨损'],['orientation','刀尖方位 1–9'],['physicalX','实际 X 几何'],['physicalZ','实际 Z 几何']];
  return `<div class="cnc-offset-tabs"><button data-offset-page="work" class="${state.offsetPage === 'work' ? 'selected' : ''}"><i data-lucide="locate-fixed"></i>工件坐标</button><button data-offset-page="tool" class="${state.offsetPage === 'tool' ? 'selected' : ''}"><i data-lucide="drill"></i>刀具几何/磨损</button></div>${state.offsetPage === 'work' ? `<div class="offset-table"><div><b>坐标系</b>${axes.map(i => `<b>${'XYZ'[i]} mm</b>`).join('')}</div>${[54,55,56,57,58,59].map(n => `<div><button data-select-work="${n}" class="${n === state.selectedWork ? 'selected' : ''}"><i data-lucide="locate-fixed"></i>G${n}${n === state.modal.workSystem ? ' ●' : ''}</button>${axes.map(i => `<input aria-label="G${n} ${'XYZ'[i]}偏置" type="number" step="any" value="${data.workOffsets[n][i].toFixed(3)}" data-work-offset="${n}" data-axis-index="${i}">`).join('')}</div>`).join('')}</div>` : `<label class="cnc-tool-selector">补偿号<select id="offset-tool">${Array.from({length:400},(_,i)=>i+1).map(n => `<option value="${n}" ${Number(n) === state.selectedTool ? 'selected' : ''}>${String(n).padStart(2,'0')}</option>`).join('')}</select></label><div class="tool-offset-fields">${fields.map(([field,label]) => `<label>${label}<input type="number" step="any" aria-label="${label}" data-tool-field="${field}" value="${tool[field]}"></label>`).join('')}</div>`}<form id="touch-form" class="cnc-touch-form"><strong><i data-lucide="scan-line"></i>接触测量 / 对刀</strong><label>写入<select id="touch-target"><option value="work">G${state.selectedWork} 工件偏置</option>${state.system === 'mill' ? '<option value="length">当前补偿号刀长 H</option>' : '<option value="geometry">当前补偿号刀具几何</option>'}</select></label><label>测量轴<select id="touch-axis">${axes.map(i => `<option value="${i}">${'XYZ'[i]}</option>`).join('')}</select></label><label>接触点已知坐标<input id="touch-known" type="number" step="any" value="0"></label><button type="submit"><i data-lucide="ruler"></i>测量写入</button><p>JOG/手轮将刀尖移到接触点。铣削填边缘或端面坐标；车削 X 填实测直径，Z 填端面位置。只修改选中轴。</p></form>`;
}

function bindOffsetInputs() {
  $$('[data-offset-page]').forEach(b => b.onclick = () => { state.offsetPage = b.dataset.offsetPage; renderCNCscreen(); });
  $$('[data-select-work]').forEach(b => b.onclick = () => { state.selectedWork = Number(b.dataset.selectWork); renderCNCscreen(); });
  if ($('#offset-tool')) $('#offset-tool').onchange = e => { state.selectedTool = Number(e.target.value); renderCNCscreen(); };
  $$('[data-work-offset]').forEach(input => { input.disabled = state.running; input.onchange = () => {
    if (!Number.isFinite(input.valueAsNumber)) return;
    state.controllerData.workOffsets[input.dataset.workOffset][Number(input.dataset.axisIndex)] = input.valueAsNumber;
    state.workOffset = [...state.controllerData.workOffsets[state.modal.workSystem]]; saveControllerData(); invalidateExecution();
  }; });
  $$('[data-tool-field]').forEach(input => { input.disabled = state.running; input.onchange = () => {
    const value = input.valueAsNumber, field = input.dataset.toolField;
    if (!Number.isFinite(value) || (field === 'orientation' && (!Number.isInteger(value) || value < 1 || value > 9))) { toast('补偿数值无效'); renderCNCscreen(); return; }
    const machine=currentMachinePosition();
    state.controllerData.tools[state.selectedTool][field] = value;
    if(['physicalLength','physicalX','physicalZ'].includes(field) && state.selectedTool===state.modal.tool){
      const t=state.controllerData.tools[state.selectedTool],shift=state.system==='mill'?[0,0,t.physicalLength||0]:[t.physicalX||0,0,t.physicalZ||0];
      state.manualPosition=machine.map((v,i)=>v-shift[i]);state.manual=true;state.visualToolKey=null;
      scene.makeTool(state.modal.tool,t);updateCoordinates();
    }
    saveControllerData(); invalidateExecution();
  }; });
  if ($('#touch-form')) $('#touch-form').onsubmit = event => {
    event.preventDefault(); if (state.running || !motionReady()) return;
    const axis = Number($('#touch-axis').value), known = $('#touch-known').valueAsNumber, kind = $('#touch-target').value;
    if (!Number.isFinite(known)) return;
    const machine = currentMachinePosition(), data = state.controllerData, t = data.tools[state.selectedTool];
    if (kind === 'work') data.workOffsets[state.selectedWork][axis] = machine[axis] - activeCompensation()[axis] - known;
    else if (kind === 'length') { if (axis !== 2) { toast('刀长测量使用 Z 轴'); return; } t.length = machine[2] - data.workOffsets[state.selectedWork][2] - known - t.lengthWear; }
    else { if (axis === 0) t.geometryX = machine[0] - data.workOffsets[state.selectedWork][0] - known - t.wearX; else t.geometryZ = machine[2] - data.workOffsets[state.selectedWork][2] - known - t.wearZ; }
    state.workOffset = [...data.workOffsets[state.modal.workSystem]]; saveControllerData(); invalidateExecution(); renderCNCscreen();
    toast(`${kind === 'work' ? 'G'+state.selectedWork : '刀补 '+state.selectedTool} ${'XYZ'[axis]} 测量已写入`);
  };
  if ($('#macro-form')) $('#macro-form').onsubmit = event => {
    event.preventDefault(); if (state.running) return;
    const n = $('#macro-number').valueAsNumber, v = $('#macro-value').valueAsNumber;
    if (!Number.isInteger(n) || n < 1 || n > 999 || !Number.isFinite(v)) return;
    state.controllerData.variables[n] = v; saveControllerData(); invalidateExecution(); renderCNCscreen();
  };
}

function setCncMode(mode) {
  stopJog();
  if (state.running) { toast('程序运行中请先按进给保持'); return; }
  if (state.mdiReturn) {
    const position = currentPosition();
    state.points = state.mdiReturn.points;
    state.blocks = state.mdiReturn.blocks || [];
    state.mdiReturn = null;
    state.manualPosition = position;
    state.manual = true;
    state.progress = 0;
    state.elapsed = 0;
    state.referenceReturn = false;
    invalidateExecution();
    scene.setPath(state.points);
  }
  state.controlMode = mode;
  if (mode === 'EDIT') { state.cncScreen = 'PROG'; state.editBuffer = ''; }
  if (mode === 'MDI') state.cncScreen = 'PROG';
  renderCNCscreen();
}

function setBlockSkip(enabled) {
  if (state.running) { toast('运行中不能切换跳段'); return; }
  const position = currentPosition();
  state.blockSkip = enabled;
  const result = compile();
  state.points = result.points;
  state.sourcePoints = [...result.points];
  state.issue = result.issue;
  invalidateExecution();
  state.progress = 0;
  state.manualPosition = position; state.manual = true;
  scene.setPath(state.points);
  updateCoordinates();
  renderCode();
}

function executeReferenceReturn(selectedAxis = null) {
  if (state.controlMode !== 'REF' || !motionReady(false)) return;
  if (state.machineLock) { toast('解除机床锁定后再执行实际参考点返回'); return; }
  const start = currentPosition();
  const machine = currentMachinePosition();
  const reference = state.system === 'mill' ? [0, 0, 50] : [100, 0, 100];
  const home = reference.map((v,i) => v - (machine[i] - start[i]));
  const route = selectedAxis !== null ? [start.map((v,i) => i === selectedAxis ? home[i] : v)] : state.system === 'mill'
    ? [[start[0], start[1], home[2]], home]
    : [[home[0], start[1], start[2]], home];
  state.mdiReturn = { points: state.points, blocks: state.blocks };
  state.referenceReturn = true;
  state.referenceAxes = selectedAxis === null ? (state.system === 'mill' ? [0,1,2] : [0,2]) : [selectedAxis];
  state.compiled = null;
  state.visualToolKey = null;
  let previous = start;
  state.points = [];
  route.forEach((target, segment) => {
    const segmentStart = previous;
    const samples = Array.from({ length: 9 }, (_, index) => ({
      p: segmentStart.map((value, axis) => value + (target[axis] - value) * (index / 8)), line: segment * 9 + index, rapid: true,
      duration: Math.max(.03, Math.hypot(...target.map((v,i) => v-segmentStart[i])) / 800), block: segment,
    }));
    state.points.push(...(segment ? samples.slice(1) : samples));
    previous = target;
  });
  state.manual = false;
  state.single = false;
  state.progress = 0;
  state.elapsed = 0;
  state.executedBlock = -1;
  scene.setPath(state.points);
  setRunning(true);
}

function rebuildEditedProgram() {
  const position = currentPosition();
  const preview = compile();
  state.issue = preview.issue;
  state.sourcePoints = [...preview.points];
  state.points = state.blockSkip ? preview.points.filter(point => !point.skip) : [...preview.points];
  programs[state.system] = { text: state.text, name: state.name, points: state.sourcePoints, issue: state.issue };
  state.progress = 0;
  state.manualPosition = position; state.manual = true;
  state.searchLine = null;
  invalidateExecution();
  scene.setPath(state.points);
  updateCoordinates();
  renderCode();
}

function commitCNCEdit() {
  if (state.controlMode === 'AUTO') { searchCNCProgram(); return; }
  if (state.controlMode !== 'EDIT') {
    const preview = compile(state.mdiBuffer, {start:currentPosition(), modal:state.modal, events:true});
    toast(preview.issue || 'MDI 输入完成 · 按循环启动执行');
    return;
  }
  if (!state.editBuffer.trim()) { toast('输入缓冲为空'); return; }
  const lines = state.text.split(/\r?\n/);
  if (state.editAction === 'INSERT') lines.splice(state.editLine, 0, state.editBuffer.trim());
  else lines[state.editLine] = state.editBuffer.trim();
  state.text = lines.join('\n');
  state.editLine = Math.min(state.editLine + (state.editAction === 'INSERT' ? 1 : 0), lines.length - 1);
  state.editBuffer = '';
  rebuildEditedProgram();
  toast(state.issue ? `程序段已写入；${state.issue}` : '程序段已写入并刷新刀路');
}

function searchCNCProgram() {
  const query = state.searchBuffer.trim().toUpperCase();
  if (!query) { toast('请输入行号或程序代码后搜索'); return; }
  const lines = state.text.split(/\r?\n/);
  let lineIndex = -1;
  const blockNumber = query.match(/^N0*(\d+)$/);
  if (blockNumber) {
    const number = Number(blockNumber[1]);
    lineIndex = lines.findIndex(line => new RegExp(`\\bN0*${number}\\b`, 'i').test(line));
    if (lineIndex < 0 && number > 0 && number <= lines.length) lineIndex = number - 1;
  } else {
    lineIndex = lines.findIndex(line => line.toUpperCase().includes(query));
  }
  if (lineIndex < 0) { toast(`未找到程序内容：${query}`); return; }
  state.searchLine = lineIndex;
  state.cncScreen = 'PROG';
  renderCNCscreen();
  toast(`程序搜索定位到第 ${lineIndex + 1} 行`);
}

function deleteCNCLine() {
  if (state.controlMode === 'AUTO') { state.searchBuffer = state.searchBuffer.slice(0, -1); return; }
  if (state.controlMode !== 'EDIT') { state.mdiBuffer = state.mdiBuffer.slice(0, -1); return; }
  if (state.editBuffer) { state.editBuffer = state.editBuffer.slice(0, -1); return; }
  const lines = state.text.split(/\r?\n/);
  if (!lines.length) return;
  lines.splice(Math.min(state.editLine, lines.length - 1), 1);
  state.text = lines.join('\n');
  state.editLine = Math.min(state.editLine, Math.max(0, lines.length - 1));
  rebuildEditedProgram();
  toast('当前程序段已删除');
}

function runMdiBlock() {
  if (state.mdiReturn) { setRunning(true); return; }
  const command = state.mdiBuffer.trim();
  if (!command) { toast('MDI 输入为空'); return; }
  if (!prepareExecution(command, true)) return;
  state.mdiBuffer = '';
  setRunning(true);
  renderCNCscreen();
}

function showController() {
  ensureMachineAudio();
  const axes = state.system === 'mill' ? ['X', 'Y', 'Z'] : ['X', 'Z'];
  const modes = [['EDIT', '编辑', 'pencil'], ['AUTO', '自动', 'list-video'], ['MDI', 'MDI', 'terminal'], ['JOG', '点动', 'move'], ['HANDLE', '手轮', 'circle-dot'], ['REF', '回零', 'crosshair']];
  const steps = [['0.001', '×1'], ['0.01', '×10'], ['0.1', '×100'], ['1', '×1000']];
  const numberKeys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '+', '-', '0', '.'];
  const letterKeys = ['X', 'Y', 'Z', 'G', 'M', 'F', 'S', 'T', 'N', 'H', 'D', 'I', 'J', 'K', 'R', 'P', 'Q', 'L', 'U', 'W', '#', '[', ']', '=', '/', '*'];
  const keySymbols = { '7':'chart-no-axes-column-increasing','8':'network','9':'panel-top','4':'arrow-left','5':'circle','6':'arrow-right','1':'corner-down-left','2':'arrow-down','3':'corner-down-right','+':'plus','-':'minus','0':'circle-dot','.':'dot', X:'move-horizontal',Y:'move-vertical',Z:'move-3d',G:'code-xml',M:'cpu',F:'gauge',S:'rotate-3d',T:'drill',N:'list-ordered',H:'ruler',D:'ruler' };
  const dataKey = key => `<button class="cnc-data-key ${/[A-Z]/.test(key) ? 'cnc-letter-key' : ''}" data-key="${key}" aria-label="输入 ${key}" title="输入 ${key}"><i data-lucide="${keySymbols[key] || 'code-xml'}"></i><span>${key}</span></button>`;
  const commandKey = (action, icon, label, description = label) => `<button class="cnc-data-key cnc-command-key" data-action="${action}" aria-label="${description}" title="${description}"><i data-lucide="${icon}"></i><span>${label}</span></button>`;
  openDrawer(`FANUC 0i-${state.system === 'mill' ? 'M' : 'T'} 示教操作台`, `<div class="cnc-console">
    <div class="cnc-console-head"><span class="cnc-model-name"><span class="cnc-brand-name">BO</span> 数控操作面板 <small>FANUC 0i-${state.system === 'mill' ? 'M' : 'T'}</small></span><div class="cnc-console-electrical"><button id="cnc-power" aria-pressed="${state.machinePower}" title="接通或关闭机床电源"><i data-lucide="power"></i><span>机床电源</span></button><button id="cnc-servo" aria-pressed="${state.servoReady}" title="伺服使能"><i data-lucide="activity"></i><span>伺服 READY</span></button></div><span class="cnc-console-status" id="cnc-console-status"><i></i></span><span class="cnc-mode-lamp">MODE <strong id="cnc-mode-indicator"></strong></span></div>
    <div class="cnc-top-unit">
      <section class="cnc-display-unit" aria-label="CNC 显示器">
        <div class="cnc-screen-tabs">${[['POS','crosshair'], ['PROG','file-code-2'], ['OFFSET','sliders-horizontal'], ['SYSTEM','settings-2'], ['MESSAGE','message-square-text'], ['ALARM','triangle-alert'], ['MACRO','variable']].map(([screen, icon]) => `<button class="cnc-screen-tab ${state.cncScreen === screen ? 'selected' : ''}" data-screen="${screen}" aria-label="${screen} 页面"><i data-lucide="${icon}"></i>${screen}</button>`).join('')}</div>
    <div class="cnc-screen-frame"><div class="cnc-screen-brand"><span>FANUC 0i-${state.system === 'mill' ? 'M' : 'T'}</span><span id="cnc-message" role="status"></span></div><div class="cnc-screen" id="cnc-screen-content"></div><div class="cnc-mdiline"><label for="mdi-input">MDI</label><textarea id="mdi-input" rows="2" aria-label="MDI 程序块输入" autocomplete="off" spellcheck="false"></textarea><button id="mdi-clear" title="清除输入" aria-label="清除输入"><i data-lucide="delete"></i></button><div class="cnc-coordinate-commands"><button id="cnc-set-zero" title="以当前位置设置G54工件零点" aria-label="设置G54工件零点"><i data-lucide="locate-fixed"></i><span>设工件零点</span></button><button id="cnc-zero-relative" title="将当前位置设为相对坐标零点" aria-label="清零相对坐标"><i data-lucide="target"></i><span>相对清零</span></button></div></div></div>
        <div class="cnc-softkeys">${[['POS','crosshair'], ['PROG','file-code-2'], ['OFFSET','sliders-horizontal'], ['SYSTEM','settings-2'], ['MESSAGE','message-square-text'], ['ALARM','triangle-alert'], ['MACRO','variable']].map(([screen, icon], index) => `<button data-screen="${screen}" aria-label="F${index + 1} ${screen}"><small>F${index + 1}</small><i data-lucide="${icon}"></i><span>${screen}</span></button>`).join('')}</div>
      </section>
      <section class="cnc-keyboard-unit" aria-label="CNC 数据键盘">
        <div class="cnc-keyboard-title">数据输入面板<span>EDIT · MDI · 程序搜索</span></div>
        <div class="cnc-keyboard-grid">${numberKeys.map(dataKey).join('')}${letterKeys.filter(key => state.system === 'mill' || key !== 'Y').map(dataKey).join('')}${commandKey('eob','corner-down-left','EOB','程序块换行')}${commandKey('insert','list-plus','INSERT','选择程序插入方式')}${commandKey('alter','replace','ALTER','选择程序替换方式')}${commandKey('delete','delete','DELETE','删除输入或程序段')}${commandKey('clear','eraser','CAN','清除输入缓冲')}${commandKey('input','corner-down-left','INPUT','输入或提交当前程序段')}</div>
      </section>
    </div>
    <div class="cnc-operator-unit">
      <section class="cnc-control-section">
        <div class="cnc-section-label"><i data-lucide="sliders-horizontal"></i>运行方式</div><div class="cnc-mode-selector">${modes.map(([mode, label, icon]) => `<button class="cnc-mode-key ${state.controlMode === mode ? 'selected' : ''}" data-mode="${mode}" aria-label="${label}模式" title="${label}模式"><i data-lucide="${icon}"></i><span>${label}</span></button>`).join('')}</div>
        <div class="cnc-section-label cnc-jog-label"><i data-lucide="move-3d"></i>手动轴移动 <span>JOG</span></div><div class="cnc-step-selector">${steps.map(([step, label]) => `<button class="cnc-step-key ${Number(step) === state.jogStep ? 'selected' : ''}" data-jog-step="${step}" title="${step} 毫米增量" aria-label="点动增量 ${step} 毫米"><i data-lucide="${step === '0.001' ? 'move-down-right' : step === '0.01' ? 'move-diagonal-2' : step === '0.1' ? 'move-3d' : 'fast-forward'}"></i><span>${label}</span></button>`).join('')}</div>
        <div id="cnc-reference-status" class="cnc-reference-status"></div><div class="cnc-axis-pad">${axes.map(axis => `<div class="jog-axis"><span>${axis}<small>轴</small></span><button data-jog="${axis}" data-direction="-1" aria-label="${axis}负向点动" title="${axis}负向"><i data-lucide="${axis === 'X' ? 'arrow-left' : axis === 'Y' ? 'arrow-down' : 'arrow-down-left'}"></i></button><button data-jog="${axis}" data-direction="1" aria-label="${axis}正向点动" title="${axis}正向"><i data-lucide="${axis === 'X' ? 'arrow-right' : axis === 'Y' ? 'arrow-up' : 'arrow-up-right'}"></i></button></div>`).join('')}</div>
      </section>
      <section class="cnc-control-section cnc-motion-section">
        <div class="cnc-section-label"><i data-lucide="workflow"></i>运行与辅助功能</div><div class="cnc-cycle-controls"><button class="cnc-cycle-start" id="cnc-cycle-start"><i data-lucide="play"></i><span>循环启动</span></button><button id="cnc-stop" class="cnc-stop-key"><i data-lucide="pause"></i><span>进给保持</span></button><button id="cnc-cycle-reset" class="cnc-reset-key"><i data-lucide="rotate-ccw"></i><span>复位</span></button><button id="cnc-estop" class="cnc-estop-key" aria-pressed="${state.emergencyStop}" aria-label="${state.emergencyStop ? '释放急停' : '急停'}" title="${state.emergencyStop ? '释放急停' : '急停'}"><i data-lucide="octagon-alert"></i><b>${state.emergencyStop ? '释放急停' : '急停'}</b></button></div>
        <div class="cnc-function-controls"><button id="cnc-optional-stop" aria-pressed="${state.optionalStop}" title="M01 选择停止"><i data-lucide="pause-circle"></i><span>选择停止</span></button><button id="cnc-single" aria-pressed="${state.single}" title="单段运行"><i data-lucide="step-forward"></i><span>单段</span></button><button id="cnc-dry-run" aria-pressed="${state.dryRun}" title="空运行，跳过材料去除"><i data-lucide="wind"></i><span>空运行</span></button><button id="cnc-machine-lock" aria-pressed="${state.machineLock}" title="锁定轴位置，仅回放程序"><i data-lucide="lock-keyhole"></i><span>机床锁定</span></button><button id="cnc-block-skip" aria-pressed="${state.blockSkip}" title="跳过斜线程序段"><i data-lucide="list-filter"></i><span>跳段</span></button></div>
        <div class="cnc-aux-controls"><button id="cnc-spindle" aria-pressed="${state.spindleOn}" title="主轴启动或停止"><i data-lucide="fan"></i><span>主轴启动</span></button><button id="cnc-spindle-direction" aria-pressed="${state.spindleDirection < 0}" title="切换主轴正转/反转"><i data-lucide="rotate-cw"></i><span>正反转</span></button><button id="cnc-coolant" aria-pressed="${state.coolantOn}" title="冷却液开关"><i data-lucide="waves"></i><span>冷却液关</span></button><button id="cnc-worklight" aria-pressed="${state.workLightOn}" title="工作灯开关"><i data-lucide="lightbulb"></i><span>工作灯关</span></button><button id="door-toggle" aria-pressed="${scene.doorOpen}" title="打开或关闭机床舱门"><i data-lucide="door-open"></i><span>${scene.doorOpen ? '关闭舱门' : '舱门开关'}</span></button><button id="cnc-home" ${state.controlMode !== 'REF' ? 'disabled' : ''} title="按参考点模式返回机床参考位置"><i data-lucide="house"></i><span>参考点返回</span></button></div>
      </section>
      <section class="cnc-control-section cnc-override-section">
        <div class="cnc-section-label"><i data-lucide="gauge"></i>倍率调整</div><label class="cnc-override"><span><b>进给倍率</b><strong id="feed-override-value">${state.speed}%</strong></span><input id="feed-override" type="range" min="10" max="200" step="10" value="${state.speed}" aria-label="进给倍率"></label><label class="cnc-override"><span><b>快速倍率</b><strong id="rapid-override-value">${state.rapidOverride}%</strong></span><input id="rapid-override" type="range" min="0" max="100" step="25" value="${state.rapidOverride}" aria-label="快速移动倍率"></label><label class="cnc-override"><span><b>主轴倍率</b><strong id="spindle-override-value">${Math.round(800 * state.spindleOverride / 100)} rpm</strong></span><input id="spindle-override" type="range" min="50" max="150" step="10" value="${state.spindleOverride}" aria-label="主轴倍率"></label><div class="cnc-override-marks"><span>0</span><span>100</span><span>200</span></div>
      </section>
    </div>
    <p class="cnc-local-note">面板按0i示教操作定义驱动三维仿真，状态、倍率和轴位置同步显示。</p>
  </div>`, 'cnc');
  renderCNCscreen();
  $$('[data-screen]').forEach(button => button.onclick = () => { state.cncScreen = button.dataset.screen; renderCNCscreen(); });
  const soundButton = document.createElement('button');
  soundButton.id = 'cnc-sound'; soundButton.title = '合成机床声音开关';
  soundButton.innerHTML = '<i data-lucide="volume-2"></i><span>声音 ON</span>';
  soundButton.setAttribute('aria-pressed', state.soundEnabled);
  $('.cnc-console-electrical').append(soundButton);
  soundButton.onclick = () => {
    state.soundEnabled = !state.soundEnabled;
    if (state.soundEnabled) ensureMachineAudio();
    syncMachineAudio(); renderCNCscreen();
  };
  const volume = document.createElement('label');
  volume.className = 'cnc-volume-control';
  volume.title = '合成声音音量';
  volume.innerHTML = `<i data-lucide="volume-1"></i><input id="cnc-volume" type="range" min="0" max="100" step="5" value="${state.soundVolume}" aria-label="机床声音音量"><output>${state.soundVolume}%</output>`;
  $('.cnc-console-electrical').append(volume);
  $('#cnc-volume').oninput = () => {
    state.soundVolume = Number($('#cnc-volume').value);
    volume.querySelector('output').textContent = `${state.soundVolume}%`;
    syncMachineAudio();
  };
  const focusButton = document.createElement('button');
  focusButton.id = 'cnc-tool-view';
  focusButton.title = '聚焦或恢复机床视图';
  focusButton.innerHTML = `<i data-lucide="scan-search"></i><span>${state.controllerToolFocus ? '整机视图' : '刀尖近景'}</span>`;
  focusButton.setAttribute('aria-pressed', state.controllerToolFocus);
  $('.cnc-console-head').append(focusButton);
  focusButton.onclick = () => {
    state.controllerToolFocus = !state.controllerToolFocus;
    if (state.controllerToolFocus) scene.focusTool();
    else scene.frameForController();
    focusButton.setAttribute('aria-pressed', state.controllerToolFocus);
    focusButton.innerHTML = `<i data-lucide="${state.controllerToolFocus ? 'focus' : 'scan-search'}"></i><span>${state.controllerToolFocus ? '整机视图' : '刀尖近景'}</span>`;
    icons();
  };
  icons();
  $$('[data-position-page]').forEach(button => button.onclick = () => { state.positionPage = button.dataset.positionPage; renderCNCscreen(); });
  $$('.cnc-mode-key').forEach(button => button.onclick = () => setCncMode(button.dataset.mode));
  $$('.cnc-step-key').forEach(button => button.onclick = () => {
    state.jogStep = Number(button.dataset.jogStep);
    $$('.cnc-step-key').forEach(item => item.classList.toggle('selected', item === button));
    toast(`手动增量设为 ${state.jogStep} mm`);
  });
  $$('[data-jog]').forEach(button => button.onclick = () => {
    if (!state.machinePower || !state.servoReady || state.emergencyStop) { toast('机床电源或伺服未就绪'); return; }
    const axis = button.dataset.jog.toLowerCase();
    const index = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
    if (state.controlMode === 'REF') { executeReferenceReturn(index); return; }
    if (!['JOG', 'HANDLE'].includes(state.controlMode)) { toast('先选择 JOG 或手轮模式'); return; }
    const next = currentPosition();
    next[index] += Number(button.dataset.direction) * state.jogStep;
    state.manualPosition = next;
    invalidateExecution();
    state.manual = true;
    state.progress = 0;
    updateCoordinates();
    renderCNCscreen();
  });
  // JOG 长按持续移动；HANDLE 每次脉冲按所选增量移动，REF 只触发回参考点。
  $$('[data-jog]').forEach(button => {
    let delay;
    const release=()=>{clearTimeout(delay);stopJog();};
    button.onpointerdown=event=>{
      if(state.controlMode!=='JOG'||button.disabled)return;
      button.setPointerCapture(event.pointerId);
      delay=setTimeout(()=>{
        let stamp=performance.now();
        jogTimer=setInterval(()=>{
          if(!state.machinePower||!state.servoReady||state.emergencyStop||state.running){release();return;}
          const now=performance.now(),dt=Math.min(.2,(now-stamp)/1000);stamp=now;
          const index='XYZ'.indexOf(button.dataset.jog),next=currentPosition();
          next[index]+=Number(button.dataset.direction)*(300*state.speed/100)/60*dt;
          state.manualPosition=next;state.manual=true;invalidateExecution();updateCoordinates();renderCNCscreen();
        },40);
      },250);
    };
    button.onpointerup=release;button.onpointercancel=release;button.onlostpointercapture=release;
  });
  $('#cnc-power').onclick = () => {
    stopJog();
    state.machinePower = !state.machinePower;
    state.resetRequired = true;
    state.referenced = [false, false, false];
    if (!state.machinePower) {
      state.controllerData.variables = Object.fromEntries(Object.entries(state.controllerData.variables).filter(([n])=>Number(n)>=500));
      saveControllerData(); invalidateExecution();
      state.servoReady = false;
      state.spindleOn = false;
      state.coolantOn = false;
      state.modal.spindle = 0; state.modal.coolant = false; state.auxOverride = {};
      scene.setSpindleRunning(false);
      scene.setCoolant(false);
      setRunning(false);
    }
    toast(state.machinePower ? '机床电源已接通；请确认伺服就绪' : '机床电源已关闭');
    renderCNCscreen();
  };
  $('#cnc-servo').onclick = () => {
    if (!state.machinePower || state.emergencyStop || state.resetRequired) { toast('接通机床电源、释放急停并按复位后再使能伺服'); return; }
    state.servoReady = !state.servoReady;
    if (!state.servoReady) setRunning(false);
    toast(state.servoReady ? '轴伺服已就绪' : '轴伺服已关闭');
    renderCNCscreen();
  };
  $('#cnc-spindle').onclick = () => {
    if (!state.machinePower || !state.servoReady || state.emergencyStop) { toast('机床电源或伺服未就绪'); return; }
    if(!state.spindleOn && scene.doorOpen){toast('请关闭舱门后启动主轴');return;}
    state.spindleOn = !state.spindleOn;
    state.modal.spindle = state.spindleOn ? state.spindleDirection : 0;
    state.auxOverride.spindle = state.modal.spindle;
    scene.setSpindleSpeed((state.commandRpm || state.modal.rpm) * state.spindleOverride / 100);
    scene.setSpindleRunning(state.spindleOn);
    renderCNCscreen();
  };
  $('#cnc-spindle-direction').onclick = () => {
    if (state.spindleOn) { toast('先停止主轴再切换旋向'); return; }
    state.spindleDirection *= -1;
    scene.setSpindleDirection(state.spindleDirection);
    renderCNCscreen();
  };
  $('#cnc-coolant').onclick = () => {
    if (!state.machinePower || state.emergencyStop) { toast('机床电源未就绪'); return; }
    state.coolantOn = !state.coolantOn;
    state.modal.coolant = state.coolantOn;
    state.auxOverride.coolant = state.coolantOn;
    scene.setCoolant(state.coolantOn);
    renderCNCscreen();
  };
  $('#cnc-worklight').onclick = () => {
    state.workLightOn = !state.workLightOn;
    scene.setWorkLight(state.workLightOn);
    renderCNCscreen();
  };
  $('#cnc-single').onclick = () => {
    if (state.running) { toast('程序运行中不能切换单段'); return; }
    state.single = !state.single;
    renderCNCscreen();
  };
  $('#cnc-dry-run').onclick = () => {
    if (state.running) { toast('程序运行中不能切换空运行'); return; }
    state.dryRun = !state.dryRun;
    scene.resetMaterialRemoval(state.points, settings.tool);
    if (!state.dryRun && !state.machineLock) scene.updateMaterialRemoval(state.points, state.progress, settings.tool);
    renderCode();
    renderCNCscreen();
  };
  $('#cnc-machine-lock').onclick = () => {
    if (state.running) { toast('程序运行中不能切换机床锁定'); return; }
    if (!state.machineLock) state.lockedPosition = currentPosition();
    else { state.manualPosition = [...state.lockedPosition]; state.manual = true; state.lockedPosition = null; invalidateExecution(); }
    state.machineLock = !state.machineLock;
    updateCoordinates();
    renderCode();
    renderCNCscreen();
    toast(state.machineLock ? '机床锁定：程序演示继续，轴位置保持' : '机床锁定已解除');
  };
  $('#cnc-block-skip').onclick = () => setBlockSkip(!state.blockSkip);
  $('#door-toggle').onclick = () => {
    scene.setDoorOpen(!scene.doorOpen);
    if(scene.doorOpen){
      setRunning(false);state.spindleOn=false;scene.setSpindleRunning(false);
      state.modal.spindle=0;state.auxOverride.spindle=0;toast('舱门打开：循环保持，主轴停止；手动点动可继续对刀');
    }
    $('#door-toggle span').textContent = scene.doorOpen ? '关闭舱门' : '舱门开关';
    renderCNCscreen();
  };
  $('#cnc-home').onclick = () => {
    executeReferenceReturn();
  };
  $('#cnc-stop').onclick = () => setRunning(false);
  $('#cnc-cycle-start').onclick = cycleStart;
  $('#cnc-optional-stop').onclick = () => { state.optionalStop = !state.optionalStop; renderCNCscreen(); };
  $('#cnc-cycle-reset').onclick = reset;
  $('#cnc-estop').onclick = () => {
    stopJog();
    state.emergencyStop = !state.emergencyStop;
    if (state.emergencyStop) {
      state.alarm = 'EMG：急停回路断开';
      state.resetRequired = true;
      state.referenced = [false, false, false];
      state.servoReady = false;
      state.spindleOn = false;
      state.coolantOn = false;
      state.modal.spindle = 0; state.modal.coolant = false; state.auxOverride = {};
      scene.setSpindleRunning(false);
      scene.setCoolant(false);
      setRunning(false);
    } else {
      state.alarm = '急停已释放；按复位清除报警，再使能伺服';
      state.machinePower = true;
    }
    renderCNCscreen();
  };
  $('#feed-override').oninput = () => {
    state.speed = Number($('#feed-override').value);
    $('#speed').value = String(state.speed);
    $('#speed-value').textContent = state.speed;
    $('#speed').style.setProperty('--fill', `${(state.speed - 10) / 190 * 100}%`);
    renderCNCscreen();
  };
  $('#spindle-override').oninput = () => {
    state.spindleOverride = Number($('#spindle-override').value);
    scene.setSpindleSpeed((state.commandRpm || state.modal.rpm) * state.spindleOverride / 100);
    renderCNCscreen();
  };
  $('#rapid-override').oninput = () => {
    state.rapidOverride = Number($('#rapid-override').value);
    renderCNCscreen();
  };
  $('#cnc-set-zero').onclick = () => { state.cncScreen = 'OFFSET'; state.offsetPage = 'work'; renderCNCscreen(); toast('选择测量轴与接触点已知坐标，再按测量写入'); };
  $('#cnc-zero-relative').onclick = () => {
    state.zeroPosition = currentMachinePosition();
    state.positionPage = 'relative';
    renderCNCscreen();
    toast('相对坐标已清零');
  };
  $('#mdi-input').oninput = () => {
    const value = $('#mdi-input').value.toUpperCase();
    if (state.controlMode === 'EDIT') state.editBuffer = value;
    else if (state.controlMode === 'AUTO') state.searchBuffer = value;
    else state.mdiBuffer = value;
    const bufferDisplay = $('#cnc-screen-content .cnc-editor-buffer code');
    if (bufferDisplay) bufferDisplay.textContent = value || '—';
  };
  $('#mdi-clear').onclick = () => {
    if (state.controlMode === 'EDIT') state.editBuffer = '';
    else if (state.controlMode === 'AUTO') state.searchBuffer = '';
    else state.mdiBuffer = '';
    renderCNCscreen();
    $('#mdi-input').focus();
  };
  $$('[data-key]').forEach(button => button.onclick = () => {
    if (state.controlMode === 'EDIT') state.editBuffer += button.dataset.key;
    else if (state.controlMode === 'AUTO') state.searchBuffer += button.dataset.key;
    else state.mdiBuffer += button.dataset.key;
    renderCNCscreen();
  });
  $('#mdi-input').onkeydown = event => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); commitCNCEdit(); }
  };
  $$('[data-action]').forEach(button => button.onclick = () => {
    const action = button.dataset.action;
    if (action === 'clear') {
      if (state.controlMode === 'EDIT') state.editBuffer = '';
      else if (state.controlMode === 'AUTO') state.searchBuffer = '';
      else state.mdiBuffer = '';
    }
    if (action === 'delete') deleteCNCLine();
    if (action === 'insert' || action === 'alter') {
      if (state.controlMode !== 'EDIT') toast('INSERT 和 ALTER 需要 EDIT 模式');
      else { state.editAction = action === 'insert' ? 'INSERT' : 'ALTER'; toast(`程序编辑方式：${state.editAction}`); }
    }
    if (action === 'eob') { if(state.controlMode === 'EDIT')state.editBuffer+='\n'; else if(state.controlMode === 'MDI')state.mdiBuffer+='\n'; }
    if (action === 'input') commitCNCEdit();
    renderCNCscreen();
  });
}

function showViewMenu() {
  openDrawer('视窗视图', `<p class="drawer-intro">切换机床观察方向，并控制场景辅助显示。</p><div class="view-grid">${[['iso', '立体', 'box'], ['front', '正视', 'square'], ['top', '俯视', 'panel-top'], ['left', '左视', 'panel-left'], ['right', '右视', 'panel-right'], ['rear', '后视', 'panel-bottom']].map(([view, label, icon]) => `<button class="view-choice ${scene.view === view ? 'selected' : ''}" data-camera-view="${view}"><i data-lucide="${icon}"></i><span>${label}</span></button>`).join('')}</div><div class="view-options"><label><input id="view-grid" type="checkbox" ${scene.grid.visible ? 'checked' : ''}> 坐标网格</label><label><input id="view-axes" type="checkbox" ${scene.axesHelper.visible ? 'checked' : ''}> XYZ 轴向</label></div><button class="secondary-button" id="view-fit"><i data-lucide="focus"></i>适合窗口</button>`, '');
  $$('[data-camera-view]').forEach(button => button.onclick = () => {
    $$('[data-camera-view]').forEach(item => item.classList.toggle('selected', item === button));
    $$('[data-view]').forEach(item => item.classList.toggle('selected', item.dataset.view === button.dataset.cameraView));
    scene.fit(button.dataset.cameraView);
  });
  $('#view-grid').onchange = () => { scene.grid.visible = $('#view-grid').checked; $('#toggle-grid').setAttribute('aria-pressed', scene.grid.visible); };
  $('#view-axes').onchange = () => { scene.axesHelper.visible = $('#view-axes').checked; };
  $('#view-fit').onclick = () => scene.fit(scene.view);
}

function bindMeasurement() {
  const button = $('#measure');
  button.onclick = () => {
    const active = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', active);
    button.classList.toggle('selected', active);
    measurementStart = null;
    scene.clearMeasurement();
    $('#measure-readout').textContent = active ? '选择起点' : '';
    $('#scene').classList.toggle('measuring', active);
  };
  $('#scene').addEventListener('click', event => {
    if (button.getAttribute('aria-pressed') !== 'true') return;
    const point = scene.pick(event.clientX, event.clientY);
    if (!point) { $('#measure-readout').textContent = '未选中模型表面'; return; }
    if (!measurementStart) {
      measurementStart = point;
      $('#measure-readout').textContent = '起点已选 · 选择终点';
      return;
    }
    const distance = scene.setMeasurement(measurementStart, point);
    $('#measure-readout').textContent = `两点距离  ${distance.toFixed(3)} mm`;
    measurementStart = null;
    button.setAttribute('aria-pressed', 'false');
    button.classList.remove('selected');
    $('#scene').classList.remove('measuring');
  });
}

function updateCoordinates() {
  if (!state.points.length && !state.manual) {
    for (const axis of 'xyz') $(`#axis-${axis}`).textContent = '—';
    $('#progress-label').innerHTML = '0.0 <small>%</small>';
    $('#timeline').value = 0;
    $('#timeline').style.setProperty('--fill', '0%');
    $('#elapsed').textContent = '00:00';
    scene.tool.visible = false;
    return;
  }
  scene.tool.visible = true;
  const p = currentPosition();
  const previous = scene?.currentPoint;
  const moving = previous && p.some((value, i) => Math.abs(value - previous[i]) > 1e-7);
  if (moving && !state.machineLock) lastMotionTime = performance.now();
  for (const [i, axis] of [...'xyz'].entries()) {
    const value = state.coordinate === 'remaining' ? (state.points.at(-1)?.p[i] ?? p[i]) - p[i] : p[i];
    $(`#axis-${axis}`).textContent = `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(3).padStart(7, '0')}`;
  }
  if (!state.machineLock) scene?.setPosition(p);
  if (!state.dryRun && !state.machineLock) {
    if (state.manual && state.spindleOn) scene?.updateManualCut(previous, p, settings.tool, state.controllerData.tools[settings.tool]?.radius || 5);
    else if (!state.manual) scene?.updateMaterialRemoval(state.points, state.progress, settings.tool);
  }
  const segment = state.points[Math.min(state.points.length - 1, Math.floor(state.progress * Math.max(0, state.points.length - 1)) + 1)];
  if (moving && scene?.cuttingActivity) lastCutTime = performance.now();
  scene?.setCuttingActive(!!(moving && state.spindleOn && !state.dryRun && !state.machineLock && (state.manual || (state.running && segment && !segment.rapid && segment.spindle !== 0)) && performance.now() - lastCutTime < 110));
  if (scene?.cuttingActive && scene.cuttingActivity) scene.spawnChips();
  syncMachineAudio();
  $('#progress-label').innerHTML = `${(state.progress * 100).toFixed(1)} <small>%</small>`;
  $('#timeline').value = Math.round(state.progress * 1000);
  $('#timeline').style.setProperty('--fill', `${state.progress * 100}%`);
  const seconds = Math.floor(state.elapsed);
  $('#elapsed').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function setRunning(running) {
  if (running && (state.emergencyStop || !state.machinePower || !state.servoReady || state.resetRequired)) { toast('机床电源、复位、伺服或急停状态不允许运行'); return; }
  state.running = running;
  if (!running) scene?.setCuttingActive(false);
  if (!running) { lastCutTime = -Infinity; lastMotionTime = -Infinity; }
  syncMachineAudio();
  $('.studio').classList.toggle('running', running);
  const complete = state.progress >= 1;
  $('#run-state-text').textContent = running ? (state.single ? '单段回放' : '正在回放') : state.issue ? '程序含未支持指令' : complete ? '回放完成' : state.progress > 0 ? '已暂停' : '准备就绪';
  $('#play').innerHTML = `<i data-lucide="${running ? 'pause' : 'play'}"></i><span>${running ? '暂停回放' : complete ? '重新回放' : '开始回放'}</span>`;
  $('#play').disabled = !state.loaded || !!state.issue || !state.points.length;
  icons();
  if ($('#cnc-screen-content')) renderCNCscreen();
}

function reset() {
  stopJog();
  const position = currentPosition();
  if (state.mdiReturn) {
    state.points = state.mdiReturn.points;
    state.blocks = state.mdiReturn.blocks || [];
    state.mdiReturn = null;
    scene.setPath(state.points);
  }
  state.progress = 0;
  state.elapsed = 0;
  state.manual = true;
  state.manualPosition = position;
  state.spindleOn = false;
  state.auxOverride = {};
  state.referenceReturn = false;
  state.coolantOn = false;
  state.alarm = state.emergencyStop ? '急停仍处于按下状态' : '';
  state.resetRequired = state.emergencyStop;
  state.modal = { ...defaultModal(state.system), tool: state.modal.tool, offset: state.modal.offset, workSystem: state.modal.workSystem };
  invalidateExecution();
  scene?.setSpindleRunning(false);
  scene?.setCoolant(false);
  scene?.resetMaterialRemoval(state.points, settings.tool);
  setRunning(false);
  updateCoordinates();
  renderCode();
}

async function loadSystem(system) {
  const generation = ++systemGeneration;
  if (state.text && state.loaded) programs[state.system] = { text: state.text, name: state.name, points: state.sourcePoints.length ? state.sourcePoints : state.points, issue: state.issue };
  state.system = system;
  state.controllerToolFocus = false;
  state.loaded = false;
  state.issue = null;
  state.points = [];
  state.text = '';
  state.progress = 0;
  state.elapsed = 0;
  state.manual = true;
  state.manualPosition = system === 'mill' ? [0, 0, 50] : [100, 0, 100];
  state.controllerData = { ...defaultControllerData(system), ...controllerStore[system] };
  state.modal = defaultModal(system);
  state.referenced = [false, false, false];
  state.blocks = [];
  state.compiled = null;
  state.executionPrepared = false;
  state.executedBlock = -1;
  state.selectedWork = 54;
  state.selectedTool = 1;
  state.resetRequired = true;
  state.controlMode = 'AUTO';
  state.single = false;
  state.spindleOn = false;
  state.spindleDirection = 1;
  state.auxOverride = {};
  state.coolantOn = false;
  state.workLightOn = false;
  state.machinePower = false;
  state.servoReady = false;
  state.dryRun = false;
  state.machineLock = false;
  state.lockedPosition = null;
  state.blockSkip = false;
  state.sourcePoints = [];
  state.zeroPosition = [0, 0, 0];
  state.workOffset = [...state.controllerData.workOffsets[54]];
  state.mdiReturn = null;
  state.referenceReturn = false;
  state.mdiBuffer = '';
  state.searchBuffer = '';
  state.searchLine = null;
  state.emergencyStop = false;
  state.alarm = '';
  scene?.setSpindleRunning(false);
  scene?.setSpindleDirection(1);
  scene?.setCoolant(false);
  scene?.setWorkLight(false);
  setRunning(false);
  const turning = system === 'turn';
  $('#system-number').textContent = turning ? '004' : '003';
  $('#watermark-model').textContent = turning ? '0iT' : '0iM';
  $('#machine-title').textContent = turning ? '两轴数控车削工作台' : '三轴立式加工中心';
  $('#machine-subtitle').innerHTML = `FANUC ${turning ? '0iT' : '0iM'} <span>·</span> ${turning ? '两轴车削' : '三轴加工'}`;
  $('#axis-count').textContent = turning ? 'X / Z' : 'X / Y / Z';
  $('#row-y').hidden = turning;
  $('#row-y').style.display = turning ? 'none' : '';
  $('#table-note').textContent = turning ? '车削工作区' : '三轴铣削';
  $('#scene-caption').textContent = turning ? '02 / 数控车削工作台' : '01 / 立式加工中心';
  $('#project-name').textContent = turning ? '数控车削 · 轮廓预览' : '三轴铣削 · 轮廓加工';
  $('#header-status').textContent = '独立工作台';
  $('#loading-indicator').style.display = 'flex';
  updateConfiguration();
  try {
    const content = async () => {
      if (programs[system]) return programs[system];
      if (turning) return { text: turningProgram, name: 'TURNING.cnc', ...linearPreview(turningProgram, 'turn') };
      const [text, path] = await Promise.all([
        fetch('./assets/programs/EX10.cnc').then(x => { if (!x.ok) throw new Error('EX10.cnc读取失败'); return x.text(); }),
        fetch('./assets/programs/mill-path.json').then(x => x.json()),
      ]);
      return { text: text.replace(/^\uFEFF/, ''), name: 'EX10.cnc', points: path.points, issue: null };
    };
    const program = await content();
    if (generation !== systemGeneration) return;
    const loaded = await scene.load(system);
    if (!loaded || generation !== systemGeneration) return;
    Object.assign(state, {text:program.text,name:program.name,points:program.points,issue:program.issue});
    const interpreted = compile();
    state.points = interpreted.points;
    state.issue = interpreted.issue;
    state.sourcePoints = [...state.points];
    state.points = state.blockSkip ? state.sourcePoints.filter(point => !point.skip) : [...state.sourcePoints];
    scene.makeStock(turning ? settings.turnStock : settings.stock, state.points);
    scene.makeTool(settings.tool, state.controllerData.tools[settings.tool]);
    scene.setPath(state.points);
    scene.machine.visible = $('#toggle-machine').getAttribute('aria-pressed') === 'true';
    scene.stock.visible = $('#toggle-stock').getAttribute('aria-pressed') === 'true';
    scene.wireframe($('#toggle-wire').getAttribute('aria-pressed') === 'true');
    state.loaded = true;
    $('#loading-indicator').style.display = 'none';
    $('#asset-count').textContent = turning ? '独立重构 · 卡盘 / 刀塔' : '独立重构 · 立柱 / 主轴 / 工作台';
    $('#project-subtitle').textContent = `本地工作区 · ${state.name.replace(/\.[^.]+$/, '')}`;
    renderCode();
    updateConfiguration();
    updateCoordinates();
    setRunning(false);
    if ($('#drawer').open && $('#drawer').classList.contains('cnc-drawer')) showController();
    window.dispatchEvent(new CustomEvent('machine-ready', { detail: system }));
  } catch (error) {
    if (generation !== systemGeneration) return;
    $('#loading-indicator').textContent = `载入失败：${error.message}`;
    toast(`模型载入失败：${error.message}`);
    console.error(error);
  }
}

function closeDrawer() {
  stopJog();
  const drawer = $('#drawer');
  const returnFocus = drawer.returnFocus;
  $('#drawer-backdrop').hidden = true;
  $('.studio').inert = false;
  $('.studio').classList.remove('controller-open');
  if ($('#drawer').classList.contains('cnc-drawer')) {
    scene?.releaseControllerView();
    state.controllerToolFocus = false;
  }
  $('#drawer').close();
  $('#cnc-live-readout').hidden = true;
  scene?.resize();
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  $$('.nav-item').forEach(button => {
    button.classList.toggle('active', button.dataset.page === 'run');
    if (button.dataset.page === 'run') button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
}

function openDrawer(title, content, page) {
  const drawer = $('#drawer');
  const wasOpen = drawer.open;
  const wasController = drawer.classList.contains('cnc-drawer');
  const isController = page === 'cnc';
  if (!wasOpen) drawer.returnFocus = document.activeElement;
  $('#cnc-live-readout').hidden = !isController;
  if (wasOpen && wasController && !isController) {
    $('.studio').classList.remove('controller-open');
    scene?.releaseControllerView();
    state.controllerToolFocus = false;
  }
  drawer.classList.toggle('cnc-drawer', isController);
  $('#drawer-title').textContent = title;
  $('#drawer-body').innerHTML = content;
  // 所有菜单留在同一文档合成层，避免showModal顶层与WebGL交换表面。
  $('.studio').inert = !isController;
  $('#drawer-backdrop').hidden = isController;
  if (isController && (!wasOpen || !wasController)) {
    document.documentElement.style.setProperty('--cnc-top', `${$('.topbar').getBoundingClientRect().bottom}px`);
    $('.studio').classList.add('controller-open');
    scene?.frameForController();
  }
  if (!drawer.open) drawer.show();
  drawer.setAttribute('aria-modal', String(!isController));
  $$('.nav-item').forEach(button => {
    const active = button.dataset.page === page;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  icons();
}

function showEditor() {
  openDrawer('程序编辑', `<p class="drawer-intro">编辑 NC 程序并保存。支持圆弧、宏程序、子程序、刀补与工件坐标。应用后由 AUTO/MDI 循环启动执行。</p><label class="sr-only" for="program-editor">NC程序内容</label><textarea class="editor" id="program-editor" spellcheck="false"></textarea><div class="editor-status"><span>${escapeHtml(state.name)}</span><span id="editor-lines"></span></div><div id="editor-issue" class="error-text"></div><button class="primary-button" id="apply-program"><i data-lucide="check"></i>应用到预览</button><button class="secondary-button" id="export-editor"><i data-lucide="download"></i>导出 NC 文件</button>`, 'program');
  const editor = $('#program-editor');
  editor.value = state.text;
  const count = () => $('#editor-lines').textContent = `${editor.value.split(/\r?\n/).length} 行`;
  count();
  editor.addEventListener('input', count);
  $('#apply-program').onclick = () => {
    const position = currentPosition();
    const preview = compile(editor.value);
    state.manual = true; state.manualPosition = position;
    state.text = editor.value;
    state.points = preview.points;
    state.sourcePoints = [...preview.points];
    state.issue = preview.issue;
    programs[state.system] = { text: state.text, name: state.name, ...preview };
    reset();
    scene.setPath(state.points);
    $('#editor-issue').textContent = preview.issue || '';
    if (preview.issue) { toast('编辑内容已保留；当前不支持这些指令的几何预览，可导出 NC 文件。'); return; }
    closeDrawer();
    toast(`程序已应用 · ${preview.points.length} 个几何点`);
  };
  $('#export-editor').onclick = () => saveText(editor.value, state.name);
}

function showProjects() {
  openDrawer('项目工作区', `<p class="drawer-intro">在两套已标记的数控系统间切换，并管理本地 NC 程序与机床配置。</p><button class="project-item" id="sample-mill"><i data-lucide="box"></i><div><b>三轴铣削 · EX10</b><small>FANUC 0iM / 原始轨迹</small></div><i data-lucide="arrow-up-right"></i></button><button class="project-item" id="sample-mill-cut"><i data-lucide="box"></i><div><b>三轴铣削 · 去料演示</b><small>FANUC 0iM / 多层切削</small></div><i data-lucide="arrow-up-right"></i></button><button class="project-item" id="sample-turn"><i data-lucide="disc-3"></i><div><b>数控车削 · 轮廓预览</b><small>FANUC 0iT / 两轴车削</small></div><i data-lucide="arrow-up-right"></i></button><button class="primary-button" id="project-import"><i data-lucide="folder-open"></i>打开本地 NC 程序</button><button class="secondary-button" id="project-export"><i data-lucide="download"></i>导出工作区配置</button><p class="section-label">当前工作区</p><div class="info-list"><div><span>系统</span><b>FANUC ${state.system === 'mill' ? '0iM' : '0iT'}</b></div><div><span>程序</span><b>${escapeHtml(state.name)}</b></div><div><span>单位</span><b>毫米 mm</b></div><div><span>模型</span><b>程序化三维装配</b></div></div>`, 'project');
  for (const [id, system] of [['sample-mill', 'mill'], ['sample-turn', 'turn']]) $(`#${id}`).onclick = async () => {
    delete programs[system];
    // 清空当前文本可防止切换保存覆盖已指定的样例。
    state.text = '';
    $('#system').value = system;
    closeDrawer();
    await loadSystem(system);
  };
  $('#sample-mill-cut').onclick = async () => {
    delete programs.mill;
    closeDrawer();
    if (state.system !== 'mill') {
      $('#system').value = 'mill';
      await loadSystem('mill');
    }
    const response = await fetch('./assets/programs/MILLING-REMOVAL.cnc');
    if (!response.ok) { toast('去料演示程序读取失败'); return; }
    applyFile('MILLING-REMOVAL.cnc', await response.text());
  };
  $('#project-import').onclick = openProgram;
  const libraryButton = document.createElement('button');
  libraryButton.className='secondary-button'; libraryButton.id='project-subprogram';
  libraryButton.innerHTML='<i data-lucide="library"></i>导入子程序库（M98 / G65 / G66）';
  $('#project-import').after(libraryButton);
  libraryButton.onclick=()=>{
    const input=document.createElement('input'); input.type='file'; input.multiple=true; input.accept='.cnc,.nc,.tap,.txt';
    input.onchange=async()=>{
      const library=state.controllerData.programs || {};
      for(const file of input.files){
        const source=(await file.text()).replace(/^\uFEFF/,''), number=source.match(/^\s*O\s*(\d+)/im)?.[1] || file.name.match(/^O(\d+)/i)?.[1];
        if(!number){toast(`${file.name} 未含 O 程序号`);continue;}
        library[`O${Number(number)}`]=source;
      }
      state.controllerData.programs=library;saveControllerData();invalidateExecution();
      toast(`已保存 ${Object.keys(library).length} 个子程序`);showProjects();
    }; input.click();
  };
  const libraryList=document.createElement('p');libraryList.className='drawer-intro';
  libraryList.textContent=`子程序库：${Object.keys(state.controllerData.programs || {}).join(' · ') || '空'}`;
  libraryButton.after(libraryList);icons();
  for(const [file,system,label]of [['ARC-MACRO-TEACHING.cnc','mill','铣削 · 圆弧 / 宏 / 刀补示教'],['TURN-TEACHING.cnc','turn','车削 · 圆弧 / 几何补偿示教']]){
    const button=document.createElement('button');button.className='project-item';button.dataset.teachingProgram=file;
    button.innerHTML=`<i data-lucide="route"></i><div><b>${label}</b><small>BO CNC · 可编辑教学程序</small></div><i data-lucide="arrow-up-right"></i>`;
    $('#project-import').before(button);
    button.onclick=async()=>{
      if(state.system!==system){$('#system').value=system;await loadSystem(system);}
      const response=await fetch('./assets/programs/'+file);
      if(!response.ok){toast('教学程序读取失败');return;}
      applyFile(file,await response.text());
    };
  }
  icons();
  $('#project-export').onclick = () => saveText(JSON.stringify({ format: 'bo-cnc-workspace', version: 3, system: state.system, program: { name: state.name, text: state.text }, settings, controller:state.controllerData }, null, 2), 'workspace.bo-cnc.json');
}

function showTools() {
  const choices = state.system === 'mill' ? ['Ø 10 · 平底立铣刀', 'Ø 6 · 球头立铣刀', 'Ø 12 · 圆角立铣刀'] : ['外圆车刀 · 刀尖半径 0.8'];
  openDrawer('刀具管理', `<p class="drawer-intro">选择三维预览使用的刀具，几何会同步到加工视图。</p>${choices.map((name, i) => `<button class="tool-list-item ${settings.tool === i + 1 || state.system === 'turn' ? 'active' : ''}" data-tool="${i + 1}"><span class="tool-badge">T0${i + 1}</span><div><b>${name}</b><small>${state.system === 'mill' ? '预览刀号 T0' + (i + 1) + ' · 高速钢' : '右手刀 · 方向 3'}</small></div><i data-lucide="${settings.tool === i + 1 ? 'check' : 'chevron-right'}"></i></button>`).join('')}`, 'tools');
  $$('[data-tool]').forEach(button => button.onclick = () => {
    if (state.running) { toast('先按进给保持再装刀'); return; }
    if (state.system === 'mill') { settings.tool = Number(button.dataset.tool); state.modal.tool = settings.tool; }
    invalidateExecution();
    persist();
    scene.makeTool(settings.tool, state.controllerData.tools[settings.tool]);
    updateCoordinates();
    showTools();
  });
}

function showStock() {
  const turning = state.system === 'turn';
  const names = turning ? ['直径 Ø', '轴向长度 Z'] : ['X 宽度', 'Y 长度', 'Z 高度'];
  const dimensions = turning ? settings.turnStock : settings.stock;
  openDrawer('工件与坐标', `<p class="drawer-intro">设置毛坯尺寸与材质，单位为毫米。G54 原点放在铣削毛坯顶面或车削主轴中心。</p><form id="stock-form"><div class="field"><label for="material">工件材质</label><select id="material"><option>铝合金</option><option>钢</option><option>工程塑料</option></select></div><div class="field-row">${names.map((name, i) => `<div class="field"><label for="stock-${i}">${name}</label><input id="stock-${i}" type="number" min="1" max="500" step="1" value="${dimensions[i]}" required></div>`).join('')}</div><p class="field-help">尺寸范围 1–500 mm。应用后同步更新工件几何与刀具位置。</p><button class="primary-button" type="submit"><i data-lucide="check"></i>应用工件</button></form>`, 'settings');
  $('#material').value = settings.material;
  $('#stock-form').onsubmit = event => {
    event.preventDefault();
    settings[turning ? 'turnStock' : 'stock'] = names.map((_name, i) => Number($(`#stock-${i}`).value));
    settings.material = $('#material').value;
    persist();
    scene.makeStock(turning ? settings.turnStock : settings.stock, state.points);
    scene.setPath(state.points);
    updateCoordinates();
    closeDrawer();
    toast('工件预览已更新');
  };
}

function showSettings() {
  openDrawer('工作台设置', `<p class="drawer-intro">数控加工、程序、工件、刀具和视图均在此工作台内操作。</p><div class="info-list"><div><span>控制系统</span><b>FANUC ${state.system === 'mill' ? '0iM' : '0iT'}</b></div><div><span>轴配置</span><b>${state.system === 'mill' ? 'X / Y / Z · 三轴' : 'X / Z · 两轴'}</b></div><div><span>模型</span><b>独立参数化装配</b></div><div><span>程序点</span><b>${state.points.length.toLocaleString()}</b></div></div><p class="section-label">显示</p><button class="secondary-button" id="setting-shadow"><i data-lucide="sun"></i>${settings.shadows ? '关闭' : '开启'}柔和阴影</button><button class="secondary-button" id="setting-stock"><i data-lucide="box"></i>工件尺寸与材质</button>`, 'settings');
  $('#setting-shadow').onclick = () => { settings.shadows = !settings.shadows; scene.renderer.shadowMap.enabled = settings.shadows; persist(); showSettings(); };
  $('#setting-stock').onclick = showStock;
}

function showHelp() {
  openDrawer('操作帮助', `<p class="drawer-intro">加工视图、视窗、手动点动、回放、工件和测量都由独立工作台处理。</p><div class="info-list help-shortcuts"><div><span>开始 / 暂停回放</span><kbd>Space</kbd></div><div><span>复位回放</span><kbd>R</kbd></div><div><span>适合窗口</span><kbd>F</kbd></div><div><span>打开程序</span><kbd>Ctrl O</kbd></div><div><span>关闭面板</span><kbd>Esc</kbd></div><div><span>旋转机床</span><b>鼠标左键拖动</b></div><div><span>平移视图</span><b>鼠标右键拖动</b></div><div><span>缩放视图</span><b>鼠标滚轮</b></div><div><span>测量</span><b>选择两个模型表面点</b></div><div><span>手动点动</span><b>控制面板 · 选择轴与步距</b></div></div><button class="primary-button" id="help-controller"><i data-lucide="keyboard"></i>打开 CNC 操作面板</button>`, '');
  $('#help-controller').onclick = showController;
}

function saveText(text, name) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`已导出 ${name}`);
}

function openProgram() {
  if (!state.loaded) { toast('正在载入机床，请稍候。'); return; }
  $('#file-input').click();
}

function applyFile(name, text) {
  const position = currentPosition();
  setRunning(false);
  state.manual = true; state.manualPosition = position;
  state.name = name;
  state.text = text.replace(/^\uFEFF/, '');
  state.searchBuffer = '';
  state.searchLine = null;
  const preview = compile();
  state.points = preview.points;
  state.issue = preview.issue;
  state.sourcePoints = [...preview.points];
  state.blockSkip = false;
  programs[state.system] = { text: state.text, name, ...preview };
  reset();
  scene.setPath(state.points);
  $('#project-subtitle').textContent = `本地工作区 · ${name}`;
  closeDrawer();
  if (preview.issue) { toast(preview.issue); showEditor(); }
  else toast(`已打开 ${name}`);
}

function bindEvents() {
  document.addEventListener('visibilitychange', syncMachineAudio);
  $('#system').onchange = () => loadSystem($('#system').value);
  $('#play').onclick = () => {
    ensureMachineAudio();
    if (state.running) setRunning(false);
    else cycleStart();
  };
  $('#reset').onclick = reset;
  $('#speed').oninput = () => {
    state.speed = Number($('#speed').value);
    $('#speed-value').textContent = state.speed;
    $('#speed').style.setProperty('--fill', `${(state.speed - 10) / 190 * 100}%`);
  };
  $('#timeline').oninput = () => { state.progress = Number($('#timeline').value) / 1000; state.manual = false; invalidateExecution(); setRunning(false); updateCoordinates(); renderCode(); };
  $('#single-block').onclick = () => { state.single = !state.single; $('#single-block').setAttribute('aria-pressed', state.single); };
  for (const [id, group] of [['toggle-stock', 'stock'], ['toggle-machine', 'machine'], ['toggle-path', 'path']]) {
    $(`#${id}`).onclick = () => {
      const enabled = $(`#${id}`).getAttribute('aria-pressed') !== 'true';
      $(`#${id}`).setAttribute('aria-pressed', enabled);
      $(`#${id}`).classList.toggle('selected', enabled && id === 'toggle-path');
      scene[group].visible = enabled;
    };
  }
  $('#toggle-wire').onclick = () => {
    const enabled = $('#toggle-wire').getAttribute('aria-pressed') !== 'true';
    $('#toggle-wire').setAttribute('aria-pressed', enabled);
    $('#toggle-wire').classList.toggle('selected', enabled);
    scene.wireframe(enabled);
  };
  $('#machine-display').onclick = () => {
    const modes = ['solid', 'transparent', 'hidden'];
    const next = modes[(modes.indexOf(scene.machineMode) + 1) % modes.length];
    scene.setMachineMode(next);
    const labels = { solid: '实体', transparent: '透明', hidden: '隐藏' };
    $('#machine-display').title = `机床显示：${labels[next]}`;
    $('#machine-display').setAttribute('aria-label', `机床显示：${labels[next]}`);
    $('#machine-display').classList.toggle('selected', next !== 'solid');
    $('#machine-display').innerHTML = `<i data-lucide="${next === 'hidden' ? 'eye-off' : next === 'transparent' ? 'scan-eye' : 'eye'}"></i>`;
    icons();
  };
  $('#toggle-grid').onclick = () => {
    scene.grid.visible = !scene.grid.visible;
    $('#toggle-grid').setAttribute('aria-pressed', scene.grid.visible);
    $('#toggle-grid').classList.toggle('selected', scene.grid.visible);
  };
  $('#view-menu').onclick = showViewMenu;
  bindMeasurement();
  $('#zoom-in').onclick = () => scene.zoom(.85);
  $('#zoom-out').onclick = () => scene.zoom(1.18);
  $('#fit-view').onclick = () => scene.fit(scene.view);
  $$('[data-view]').forEach(button => button.onclick = () => {
    $$('[data-view]').forEach(x => x.classList.toggle('selected', x === button));
    scene.fit(button.dataset.view);
  });
  $$('[data-coordinate]').forEach(button => button.onclick = () => {
    state.coordinate = button.dataset.coordinate;
    $$('[data-coordinate]').forEach(x => x.classList.toggle('selected', x === button));
    $('#coordinate-system').textContent = state.coordinate === 'work' ? 'G54' : 'Δ';
    $('#coord-description').textContent = state.coordinate === 'work' ? '轨迹预览坐标' : '至轨迹终点';
    $('.coordinate-footer>span:nth-child(2)').textContent = state.coordinate === 'work' ? '绝对坐标' : '剩余位移';
    updateCoordinates();
  });
  $$('.nav-item').forEach(button => button.onclick = () => ({ run: closeDrawer, cnc: showController, project: showProjects, program: showEditor, tools: showTools, settings: showSettings })[button.dataset.page]());
  $$('[data-open]').forEach(button => button.onclick = () => button.dataset.open === 'tools' ? showTools() : showStock());
  $('#edit-program').onclick = showEditor;
  $('#import-program').onclick = openProgram;
  $('#save-program').onclick = () => saveText(state.text, state.name);
  $('#help').onclick = showHelp;
  $('#workspace-menu').onclick = showProjects;
  $('#close-drawer').onclick = closeDrawer;
  $('#drawer-backdrop').onclick = closeDrawer;
  // 用户操作只标记场景变化，统一帧循环负责提交画面。
  for (const type of ['click', 'input', 'change']) document.addEventListener(type, () => scene?.invalidate());
  $('#drawer').addEventListener('cancel', () => setTimeout(closeDrawer, 0));
  window.addEventListener('resize', () => {
    if (!$('#drawer').open || !$('#drawer').classList.contains('cnc-drawer')) return;
    const bar = $('.topbar').getBoundingClientRect();
    document.documentElement.style.setProperty('--cnc-top', `${bar.bottom}px`);
    if (state.controllerToolFocus) { scene?.resize(); scene?.focusTool(); }
    else scene?.restoreControllerFrame();
  });
  $('#drawer').onclick = event => {
    const rect = $('#drawer').getBoundingClientRect();
    if (event.target === $('#drawer') && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) closeDrawer();
  };
  $('#file-input').onchange = async event => {
    const file = event.target.files[0];
    if (file) applyFile(file.name, await file.text());
    event.target.value = '';
  };
  $('#fullscreen').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => toast('可使用 F11 进入全屏。'));
  };
  $('.brand').onclick = event => { event.preventDefault(); closeDrawer(); scene.fit(); };
  $('#code-window').onclick = event => {
    const line = event.target.closest('[data-line]');
    if (!line || !state.points.length) return;
    const index = state.points.findIndex(point => point.line >= Number(line.dataset.line));
    if (index >= 0) { state.progress = index / Math.max(1, state.points.length - 1); setRunning(false); updateCoordinates(); renderCode(); }
  };
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') { event.preventDefault(); openProgram(); return; }
    if (event.key === 'Escape' && $('#drawer').open) { event.preventDefault(); closeDrawer(); return; }
    if ($('#drawer').open || /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
    if (event.code === 'Space') { event.preventDefault(); if (!$('#play').disabled) $('#play').click(); }
    else if (event.key.toLowerCase() === 'r') reset();
    else if (event.key.toLowerCase() === 'f') scene.fit();
  });
}

let lastTime = 0;
let lastCodeTime = 0;
// 轨迹点保留各段时长，渲染帧只消费时间，不再用点密度决定移动速度。
function animate(time) {
  const delta = Math.max(0, Math.min((time - lastTime) / 1000, .25));
  lastTime = time;
  if (state.manual && performance.now() - lastMotionTime > 140) scene?.setCuttingActive(false);
  if (state.running && state.points.length > 1) {
    const count = state.points.length - 1;
    let cursor = state.progress * count, budget = delta, iterations = 0;
    while (budget > 1e-8 && state.running && cursor < count && iterations++ < 400) {
      const completed = Math.floor(cursor + 1e-9), nextIndex = Math.min(count, completed + 1);
      const point = state.points[nextIndex], fraction = cursor - completed;
      if (!state.referenceReturn) applyExecutionState(point);
      const multiplier = point.rapid ? state.rapidOverride / 100 : state.dryRun ? 10 : state.speed / 100;
      if (multiplier === 0) break;
      const duration = Math.max(.001, point.duration || .03) / multiplier;
      const remaining = (1 - fraction) * duration;
      const used = Math.min(remaining, budget);
      cursor = Math.min(count, cursor + used / duration); budget -= used; state.elapsed += used;
      if (used + 1e-9 >= remaining) {
        cursor = nextIndex;
        if (!state.machineLock && point.reference) point.reference.forEach(i => { state.referenced[i] = true; });
        if (!state.referenceReturn && point.blockEnd) {
          const block = state.blocks.find(b => b.id === point.block);
          const stop = block?.events?.some(event => event.type === 'stop' && (!event.optional || state.optionalStop));
          if (state.single || stop) { state.progress = cursor / count; setRunning(false); }
        }
      }
    }
    state.progress = cursor / count;
    updateCoordinates();
    if (time - lastCodeTime > 130) { renderCode(); lastCodeTime = time; }
    if (state.progress >= 1) finishExecution();
  } else if (state.running && state.points.length <= 1) finishExecution();
  syncMachineAudio();
}

function finishExecution() {
  const position = [...(state.points.at(-1)?.p || state.manualPosition)];
  if (state.referenceReturn) (state.referenceAxes || []).forEach(i => { state.referenced[i] = true; });
  else if (state.compiled) {
    state.modal = { ...state.compiled.modal,
      spindle: state.auxOverride.spindle ?? state.compiled.modal.spindle,
      coolant: state.auxOverride.coolant ?? state.compiled.modal.coolant };
    state.controllerData = state.compiled.data;
    state.workOffset = [...state.controllerData.workOffsets[state.modal.workSystem]];
    saveControllerData();
    state.spindleOn = !!state.modal.spindle; state.coolantOn = !!state.modal.coolant;
    scene.setSpindleRunning(state.spindleOn); scene.setCoolant(state.coolantOn);
  }
  if (state.mdiReturn) {
    state.points = state.mdiReturn.points; state.blocks = state.mdiReturn.blocks || []; state.mdiReturn = null;
    state.manualPosition = position; state.manual = true; state.progress = 0; state.elapsed = 0;
    state.referenceReturn = false; invalidateExecution(); scene.setPath(state.points);
  }
  setRunning(false); updateCoordinates(); renderCode();
}

icons();
try {
  scene = new MachineScene($('#scene'));
  scene.renderer.shadowMap.enabled = settings.shadows;
  bindEvents();
  loadSystem('mill');
  scene.onFrame = animate;
  // 本地自动化读取公开的界面状态，验证交互结果。
  window.studio = { state, scene, applyFile, loadSystem, getAudio: () => machineAudio };
} catch (error) {
  $('#loading-indicator').textContent = '三维视图初始化失败，请检查显卡或使用桌面启动入口。';
  console.error(error);
}
