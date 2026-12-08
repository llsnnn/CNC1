import { MachineScene, MILL_TOOL_CHANGE_LIFT_MM } from './scene.js';
import { linearPreview, turningProgram, escapeHtml, defaultControllerData, defaultModal } from './program.js';
import { getMachineKinematics, getMachineModel, modelsForSystem, originalModelId } from './machine-models.js';
import { machineMotionSlices, normalizeMachineAxisLimits, validateMachineAxisMotion } from './machine-configurations.js';
import { defaultSinumerikModal, getSinumerikSemanticCoverage, interpretSinumerik, interpretSinumerikAsync } from './sinumerik.js';
import { interpolateVector, inverseFrame } from './kinematics.js';
import { IMPELLER_STOCK_ASSET, IMPELLER_STOCK_DIMENSIONS } from './impeller-stock.js';
import { probeVoxelGpu } from './voxel-gpu.js';
import { createNativeVoxelTrace, selectNativeVoxelBackend } from './native-voxel.js';
import { mountOperate, refreshOperate, stopOperateJog, operateMotionReason, operateStartReason } from './operate-panel.js';
import { decodeNcFile } from './nc-encoding.js';
import { normalizeFixtureBoxes } from './fixture-collision.js';
import { resolveMillAssembly, resolveMillCutter } from './mill-cutter.js';
import { CUSTOM_STOCK_SHAPE, MAX_STL_BYTES, checkCustomStockResolution, normalizeCustomStock, parseCustomStockStl } from './custom-stock.js';

const $ = selector => document.querySelector(selector);
const isMillSystem = system => system === 'mill' || system === 'five-axis';
const isFiveAxisSystem = system => system === 'five-axis';
const nativeVoxelBackend = selectNativeVoxelBackend(window.location.search);
const controllerLabel = system => isFiveAxisSystem(system) ? 'SINUMERIK 840D sl' : `FANUC 0i-${system === 'turn' ? 'T' : 'M'}`;
const axisSet = system => isFiveAxisSystem(system) ? ['X','Y','Z','A','C'] : system === 'turn' ? ['X','Z'] : ['X','Y','Z'];
const referenceIndexes = system => axisSet(system).map(axis => 'XYZAC'.indexOf(axis));
const modeCaption = (mode, system) => isFiveAxisSystem(system) ? ({ MDI:'MDA', REF:'REF POINT', HANDLE:'手轮', EDIT:'程序编辑' }[mode] || mode) : mode === 'AUTO' ? 'MEM' : mode;
const $$ = selector => [...document.querySelectorAll(selector)];
// 只转换尚未由 Lucide 处理的占位节点，避免菜单重绘时反复销毁并重建整个 SVG 树。
const icons = () => {
  const pending = document.querySelector('[data-lucide]:not(svg)');
  if (!pending || !window.lucide) return;
  window.lucide.createIcons({ attrs: { 'aria-hidden': 'true' } });
  document.querySelectorAll('svg[data-lucide]').forEach(svg => svg.removeAttribute('data-lucide'));
};
const settingsKey = 'bo-cnc-studio-settings-v2';
const voxelPrecisionMigrationKey = 'bo-cnc-voxel-precision-migration-v1';
const minimumVoxelResolutionMm = .25;
const defaultSettings = { stock: [120, 100, 30], stockShape: 'box', sweepOnly: false, fixtureBoxes: [],
  voxelMode: 'sparse', voxelResolutionMm: .5, voxelChunkSize: 32, voxelMaxUpdates: 40000, voxelDisplaySmooth: true,
  turnStock: [80, 160], tool: 1, material: '铝合金', shadows: true };
function voxelSettings(values, fallback = defaultSettings) {
  const { voxelResolutionMm, voxelChunkSize, voxelMaxUpdates, voxelDisplaySmooth } = values;
  return {
    voxelMode: 'sparse',
    voxelResolutionMm: Number.isFinite(voxelResolutionMm) && voxelResolutionMm >= minimumVoxelResolutionMm && voxelResolutionMm <= 4 ? voxelResolutionMm : fallback.voxelResolutionMm,
    voxelChunkSize: [8, 16, 32].includes(voxelChunkSize) ? voxelChunkSize : fallback.voxelChunkSize,
    voxelMaxUpdates: Number.isInteger(voxelMaxUpdates) && voxelMaxUpdates >= 1 && voxelMaxUpdates <= 250000 ? voxelMaxUpdates : fallback.voxelMaxUpdates,
    voxelDisplaySmooth: typeof voxelDisplaySmooth === 'boolean' ? voxelDisplaySmooth : fallback.voxelDisplaySmooth,
  };
}
let settings;
function normalizeMachineLimitSettings(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('机床轴限位表格式无效');
  return Object.fromEntries(Object.entries(value).map(([id, limits]) => {
    if (!getMachineModel(id)) throw new Error(`轴限位表中有未知机型 ${id}`);
    return [id, normalizeMachineAxisLimits(id, limits)];
  }));
}
try { settings = { ...defaultSettings, ...JSON.parse(localStorage.getItem(settingsKey) || '{}') }; }
catch { settings = { ...defaultSettings }; }
try {
  if (localStorage.getItem(voxelPrecisionMigrationKey) !== '1') {
    if (settings.voxelResolutionMm === 1 && settings.voxelChunkSize === 16) {
      settings.voxelResolutionMm = .5;
      settings.voxelChunkSize = 32;
      localStorage.setItem(settingsKey, JSON.stringify(settings));
    }
    localStorage.setItem(voxelPrecisionMigrationKey, '1');
  }
} catch {}
Object.assign(settings, voxelSettings(settings));
try { settings.fixtureBoxes = normalizeFixtureBoxes(settings.fixtureBoxes); }
catch { settings.fixtureBoxes = []; }
if (settings.stockShape === CUSTOM_STOCK_SHAPE) {
  try {
    settings.customStock = normalizeCustomStock(settings.customStock);
    if (!settings.sweepOnly) checkCustomStockResolution(settings.customStock, settings.voxelResolutionMm);
    settings.stock = [...settings.customStock.dimensions];
  } catch (error) { settings.stockShape = 'box'; delete settings.customStock; console.warn(error.message); }
}
try { settings.machineAxisLimits = normalizeMachineLimitSettings(settings.machineAxisLimits); }
catch (error) { settings.machineAxisLimits = {}; console.warn(error.message); }
settings.machineModels = { mill: originalModelId('mill'), turn: originalModelId('turn'), 'five-axis': originalModelId('five-axis'), ...(settings.machineModels || {}) };
const state = { system: 'mill', running: false, progress: 0, speed: 100, rapidOverride: 100, single: false, dryRun: false, machineLock: false, blockSkip: false, elapsed: 0, points: [], sourcePoints: [], text: '', name: 'EX10.cnc', coordinate: 'work', loaded: false, issue: null, manual: false, manualPosition: [0, 0, 50], controlMode: 'AUTO', jogStep: 1, cncScreen: 'POS', positionPage: 'absolute', zeroPosition: [0, 0, 0], workOffset: [0, 0, 0], spindleOn: false, spindleDirection: 1, spindleOverride: 100, coolantOn: false, workLightOn: false, machinePower: true, servoReady: true, mdiBuffer: '', searchBuffer: '', searchLine: null, editBuffer: '', editLine: 0, editAction: 'INSERT', mdiReturn: null, emergencyStop: false, alarm: '', controllerMessage: '', soundEnabled: true, soundVolume: 65, controllerToolFocus: false };
const programs = {};
// 每套控制器独立保存偏置、刀具与公共宏变量，断电后工件数据仍保留。
const controllerStorageKey = 'bo-cnc-controller-data-v1';
let controllerStore;
try { controllerStore = JSON.parse(localStorage.getItem(controllerStorageKey) || '{}'); } catch { controllerStore = {}; }
// 大型刀路保存在当前会话，避免占满浏览器 NC 目录并影响刀表、偏置的保存。
const sessionPrograms = {};
const persistentProgramLimit = 500000;
const impellerShape = 'impeller-preform';
let impellerStockMesh;
let impellerStockLoading;
function loadImpellerStockMesh() {
  impellerStockLoading ??= fetch('./' + IMPELLER_STOCK_ASSET).then(response => {
    if (!response.ok) throw new Error('叶轮 AP238 预成形毛坯读取失败');
    return response.json();
  }).then(mesh => { impellerStockMesh = mesh; }).catch(error => { impellerStockLoading = null; throw error; });
  return impellerStockLoading;
}
const lineCaches = [{ source: null, lines: [] }, { source: null, lines: [] }];
function programLines(text = state.text) {
  const cache = lineCaches[text === state.text ? 0 : 1];
  if (cache.source !== text) { cache.source = text; cache.lines = String(text || '').split(/\r?\n/); }
  return cache.lines;
}
function stockOptions() {
  const shape = settings.stockShape === 'cylinder' ? 'cylinder' : 'box';
  if (!isFiveAxisSystem(state.system)) return { shape, fixtureBoxes: state.system === 'mill' ? settings.fixtureBoxes : [] };
  const voxel = { fixtureBoxes: settings.fixtureBoxes, sweepOnly: settings.sweepOnly === true,
    ...voxelSettings(settings), voxelBackend: nativeVoxelBackend };
  if (settings.stockShape === impellerShape) {
    return { shape: impellerShape, stockMesh: impellerStockMesh, ...voxel };
  }
  if (settings.stockShape === CUSTOM_STOCK_SHAPE) {
    return { shape: CUSTOM_STOCK_SHAPE, stockMesh: settings.customStock, ...voxel };
  }
  return { shape, ...voxel };
}
Object.assign(state, { controllerData: defaultControllerData(), modal: defaultModal(), referenced: [false, false, false], controllerProfile: 'fanuc-0im',
  blocks: [], compiled: null, executionPrepared: false, optionalStop: false, resetRequired: false, executedBlock: -1,
  machinePower: false, servoReady: false, manual: true, collisionStop: false, offsetPage: 'work', selectedWork: 54, selectedTool: 1, selectedEdge: 1,
  executionStart: null, resumeProgress: null });
const checkedCollisionSegments = new WeakMap();
state.auxOverride = {};
Object.assign(state, { modelId: originalModelId('mill'), modelLoading: false, modelProgress: null, modelError: '', modelRequestedId: null });
let toastTimeout;
let scene;
let systemGeneration = 0;
let modelSelectionGeneration = 0;
let measurementStart = null;
let jogTimer = null;
let jogDelay = null;
let jogPointerActive = false;
let machineAudio = null;
let lastMotionTime = -Infinity;
let lastCutTime = -Infinity;
function stopJog() { clearInterval(jogTimer); clearTimeout(jogDelay); jogTimer = null; jogDelay = null; jogPointerActive = false; stopOperateJog(); }

// 保持与单段停止仍属于待续循环，显示模型不能把它们隐式当作已结束。
function modelMotionBusy() {
  return !!(state.running || startPreparation || state.mdiReturn || state.referenceReturn || jogPointerActive || jogTimer !== null ||
    (state.executionPrepared && !state.manual && state.progress < 1) || scene?.isToolChanging?.() ||
    performance.now() - lastMotionTime < 140);
}

function modelBusyReason() {
  return '当前运动或循环尚未结束，请先按既有流程结束运动后再切换机床模型。';
}

function updateModelControls() {
  const select = $('#machine-model');
  const current = getMachineModel(scene?.modelId || state.modelId);
  $$('[data-machine-model-name]').forEach(label => {
    const name = current?.name || '原有模型';
    if (label.textContent !== name) label.textContent = name;
  });
  if (!select) return;
  const limitations = $('#machine-model-limitations');
  if (limitations) {
    limitations.hidden = !current?.calibrationNotice;
    const description = $('#machine-model-calibration');
    if (description.textContent !== (current?.calibrationNotice || '')) description.textContent = current?.calibrationNotice || '';
  }
  const busy = modelMotionBusy();
  select.disabled = !state.loaded || busy;
  const limitsButton = $('#machine-axis-limits');
  if (limitsButton) limitsButton.disabled = !state.loaded || state.modelLoading || busy;
  const selected = state.modelLoading ? state.modelRequestedId : scene?.modelId || state.modelId;
  if (selected && select.value !== selected) select.value = selected;
  select.title = busy ? modelBusyReason() : '选择与当前控制系统兼容的机床模型';
  const progress = $('#machine-model-progress');
  progress.hidden = !state.modelLoading;
  const ratio = state.modelProgress?.ratio;
  if (Number.isFinite(ratio)) progress.value = ratio;
  else progress.removeAttribute('value');
  const status = $('#machine-model-status');
  const requested = getMachineModel(state.modelRequestedId)?.name || '机床模型';
  const phases = { loading: '准备资源', fetch: '读取资源', download: '读取资源', parse: '解析装配', prepare: '准备装配', validate: '校验坐标与挂点', ready: '同步机床状态' };
  const phase = phases[state.modelProgress?.phase] || '读取与校验资源';
  const text = state.modelError || (state.modelLoading
    ? `正在加载 ${requested} · ${phase}${Number.isFinite(ratio) ? ` ${Math.round(ratio * 100)}%` : ''}`
    : !state.loaded ? '正在载入控制系统与机床。' : busy ? `当前：${current?.name || '原有模型'}。${modelBusyReason()}`
      : `当前：${current?.name || '原有模型'}。空闲切换保留当前坐标、刀具与已加工材料。`);
  if (status.textContent !== text) status.textContent = text;
  status.dataset.state = state.modelError ? 'error' : state.modelLoading ? 'loading' : busy ? 'busy' : 'ready';
}

async function switchMachineModel(id, { restore = false, notify = true } = {}) {
  if ((!state.loaded && !restore) || modelMotionBusy()) {
    const error = !state.loaded && !restore ? '机床尚未载入，请稍候。' : modelBusyReason();
    if (notify) toast(error);
    updateModelControls();
    return { id: scene?.modelId, changed: false, blocked: true, error };
  }
  const generation = ++modelSelectionGeneration;
  const system = state.system, loadGeneration = systemGeneration;
  const model = getMachineModel(id);
  if (!model || !model.systems.includes(system)) {
    state.modelLoading = false;
    state.modelRequestedId = null;
    state.modelError = !model ? `找不到机床模型“${id}”，继续使用${getMachineModel(scene.modelId)?.name || '原有模型'}。`
      : `${model.name}不兼容当前${system === 'turn' ? '车削' : '铣削'}系统，当前模型保持不变。`;
    if (notify) toast(state.modelError);
    if ($('#cnc-screen-content')) renderCNCscreen();
    updateModelControls();
    return { id: scene.modelId, changed: false, error: state.modelError };
  }
  state.modelLoading = true;
  state.modelRequestedId = id;
  state.modelProgress = { phase: 'loading', ratio: 0 };
  state.modelError = '';
  if ($('#cnc-screen-content')) renderCNCscreen();
  updateModelControls();
  const active = () => generation === modelSelectionGeneration && loadGeneration === systemGeneration && system === state.system;
  try {
    const result = await scene.switchModel(id, {
      canCommit: () => active() && !modelMotionBusy(),
      onProgress: progress => {
        if (!active()) return;
        const ratio = Number.isFinite(progress.ratio) ? progress.ratio : progress.total > 0 ? progress.loaded / progress.total : null;
        state.modelProgress = { ...progress, ratio: Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : null };
        updateModelControls();
      },
    });
    if (!active()) return { id: scene.modelId, changed: false, cancelled: true };
    if (result?.cancelled) {
      state.modelError = '机床状态或模型选择已变化，本次模型切换已取消。';
      return result;
    }
    state.modelId = scene.modelId;
    settings.machineModels = { ...settings.machineModels, [system]: scene.modelId };
    let persistenceError = null;
    try {
      if (!persist()) throw new Error(state.settingsStorageWarning || '本地存储不可写');
    } catch (error) {
      // 场景切换已经完成；存储不可写时不能把成功的切换误报为资源载入失败。
      persistenceError = error;
      state.modelError = `已切换为${model.name}，但模型选择未能保存：${error.message || '本地存储不可用'}。`;
      if (notify) toast(state.modelError);
    }
    if (notify && result?.changed && !persistenceError) toast(`已切换为${model.name}`);
    return persistenceError ? { ...result, persisted: false, persistenceError: persistenceError.message || String(persistenceError) } : result;
  } catch (error) {
    if (!active()) return { id: scene.modelId, changed: false, cancelled: true };
    state.modelError = `${model.name}载入失败：${error.message}。继续使用${getMachineModel(scene.modelId)?.name || '原有模型'}。`;
    if (notify) toast(state.modelError);
    return { id: scene.modelId, changed: false, error: state.modelError };
  } finally {
    if (active()) {
      state.modelLoading = false;
      state.modelRequestedId = null;
      if ($('#cnc-screen-content')) renderCNCscreen();
      updateModelControls();
    }
  }
}

async function restoreMachineModel(generation) {
  const system = state.system, wanted = settings.machineModels[system] || originalModelId(system);
  const result = await switchMachineModel(wanted, { restore: true, notify: false });
  if (generation !== systemGeneration || result?.cancelled) return;
  if (result?.error) {
    const error = result.error;
    if (isFiveAxisSystem(system)) throw new Error('DMU 75 总装未就绪，五轴通道无法启动。');
    await switchMachineModel(originalModelId(system), { restore: true, notify: false });
    if (generation !== systemGeneration) return;
    state.modelError = `${error}已恢复为${getMachineModel(scene.modelId)?.name || '原有模型'}。`;
    toast(state.modelError);
  }
}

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
  try { localStorage.setItem(controllerStorageKey, JSON.stringify(controllerStore)); state.storageWarning = ''; return true; }
  catch (error) {
    if (!state.storageWarning) toast('本地存储空间不足，当前数据保留在本次会话；请导出工作区保存。');
    state.storageWarning = error.message || '本地存储不可写';
    return false;
  }
}

// NC 主程序目录与 FANUC 的 O 号子程序库分别保存；打开文件编辑不改变通道选中的程序。
function listOperatePrograms() {
  if (!isFiveAxisSystem(state.system)) return [];
  return Object.entries({ ...(state.controllerData.operatePrograms || {}), ...(sessionPrograms[state.system] || {}) })
    .filter(([, text]) => typeof text === 'string')
    .map(([name, text]) => ({ name, text }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

function rememberOperateProgram(name, text) {
  if (!isFiveAxisSystem(state.system) || !name || typeof text !== 'string') return;
  sessionPrograms[state.system] ??= {};
  if (text.length > persistentProgramLimit) {
    sessionPrograms[state.system][name] = text;
    return;
  }
  const previous = state.controllerData.operatePrograms;
  state.controllerData.operatePrograms = { ...state.controllerData.operatePrograms, [name]: text };
  if (saveControllerData()) delete sessionPrograms[state.system][name];
  else { state.controllerData.operatePrograms = previous; sessionPrograms[state.system][name] = text; }
}

function validMachineOrigin(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function fiveAxisMachineConfiguration(modelId) {
  const sceneModel = getMachineModel(scene?.modelId);
  const selectedModelId = settings.machineModels?.['five-axis'] || originalModelId('five-axis');
  const id = modelId || (sceneModel?.systems.includes('five-axis') ? sceneModel.id : selectedModelId);
  const model = getMachineModel(id);
  if (!model || !model.systems.includes('five-axis')) throw new Error(`当前机床 ${id} 未配置五轴控制器兼容关系`);
  const kinematics = getMachineKinematics(id);
  const rotaryAxes = model.definition.axes.filter(axis => axis.type === 'rotary').map(axis => axis.name);
  const adapterAxes = [...(kinematics.rotaryAxes || [])];
  if (rotaryAxes.length !== adapterAxes.length || rotaryAxes.some(axis => !adapterAxes.includes(axis))) {
    throw new Error(`机床 ${id} 的轴定义与运动学适配器不一致`);
  }
  if (typeof kinematics.defaultMachineOrigin !== 'function' || !kinematics.rotaryLimits ||
      typeof kinematics.interpolatePose !== 'function' || typeof kinematics.motionFraction !== 'function' ||
      typeof kinematics.partTipFromMachineTip !== 'function' || !Number.isInteger(kinematics.toolTableSize)) {
    throw new Error(`机床 ${id} 的运动学适配器缺少 840D 仿真所需配置`);
  }
  return { model, kinematics, rotaryAxes };
}

function effectiveMachineOrigin(stockHeight = Number(settings.stock?.[2]) || 30, kinematics = fiveAxisMachineConfiguration().kinematics) {
  const saved = state.controllerData.machineOrigin;
  return validMachineOrigin(saved) ? [...saved] : kinematics.defaultMachineOrigin(stockHeight);
}

function sinumerikOptions(options) {
  const rotary = currentRotaryPosition();
  const stockHeight = Number(settings.stock?.[2]) || 30;
  const { model, kinematics, rotaryAxes } = fiveAxisMachineConfiguration();
  return {
      start: options.start || currentPosition(),
      modal: { ...options.modal, a: rotary.A, c: rotary.C, tool: scene?.mountedTool || options.modal?.tool || 1 },
      machineKinematics: kinematics,
      machineModelId: model.id,
      tools: state.controllerData.tools,
      workOffsets: state.controllerData.workOffsets, blockSkip: state.blockSkip,
      toolTableSize: kinematics.toolTableSize,
      rotaryAxes,
      rotaryLimits: kinematics.rotaryLimits,
      stockHeight,
      machineOrigin: effectiveMachineOrigin(stockHeight, kinematics),
    };
}

function addSinumerikState(result) {
  result.data = state.controllerData;
  result.modal = { ...result.modal, workSystem: result.modal.workOffset ?? 54 };
  return result;
}

function compile(text = state.text, options = {}) {
  if (isFiveAxisSystem(state.system)) {
    return addSinumerikState(interpretSinumerik(text, sinumerikOptions(options)));
  }
  return linearPreview(text, state.system, { data: state.controllerData, programs:state.controllerData.programs || {}, blockSkip: state.blockSkip, ...options });
}

function currentMachinePosition() {
  const tip = currentPosition();
  const baseTool = state.controllerData.tools[state.modal.tool] || {};
  const tool = isFiveAxisSystem(state.system) ? toolEdgeData(baseTool, physicalToolEdge(state.modal)) : baseTool;
  const shift = isMillSystem(state.system) ? [0, 0, tool.physicalLength || 0] : [tool.physicalX || 0, 0, tool.physicalZ || 0];
  return tip.map((v, i) => v + shift[i]);
}

function displayedMachinePosition() {
  if (!isFiveAxisSystem(state.system)) return currentMachinePosition();
  // 场景用毛坯顶面基准，840D 的 MCS 用主轴测量点和 SUPA 原点。
  const tip = currentPosition(state.displayedVoxelProgress ?? state.progress);
  const origin = effectiveMachineOrigin();
  const length = Number(scene.tool.userData.physicalLength) || 0;
  return [tip[0] - origin[0], tip[1] - origin[1], tip[2] + length - origin[2]];
}

function activeCompensation() {
  const m = state.modal, tools = state.controllerData.tools;
  if (isFiveAxisSystem(state.system)) {
    if (m.d === 0) return [0, 0, 0];
    const edge = toolEdgeData(tools[m.tool], physicalToolEdge(m));
    return [0, 0, (Number(edge.length ?? edge.physicalLength) || 0) + (Number(edge.lengthWear) || 0)];
  }
  if (isMillSystem(state.system)) return [0, 0, m.lengthMode === 49 ? 0 : (m.lengthMode === 43 ? 1 : -1) * ((tools[m.h]?.length || 0) + (tools[m.h]?.lengthWear || 0))];
  const t = tools[m.offset] || {};
  return [m.offset ? (t.geometryX || 0) + (t.wearX || 0) : 0, 0, m.offset ? (t.geometryZ || 0) + (t.wearZ || 0) : 0];
}

let startPreparation = null;
function cancelStartPreparation() {
  startPreparation?.abort();
  startPreparation = null;
  state.preparing = false;
}

function invalidateExecution() {
  cancelStartPreparation();
  state.executionPrepared = false;
  state.compiled = null;
  state.executionStart = null;
  state.resumeProgress = null;
}

function motionReady(requireReference = true) {
  if (isFiveAxisSystem(state.system)) {
    const reason = operateMotionReason(state, scene, requireReference);
    if (reason) toast(reason);
    return !reason;
  }
  if (!state.loaded || state.modelLoading) { toast('机床模型正在载入，请稍候再启动运动。'); return false; }
  const axes = referenceIndexes(state.system);
  const error = !state.machinePower ? '请先接通机床电源' : state.emergencyStop ? '请释放急停并按复位' : state.resetRequired ? '请按复位清除启动/急停状态' : !state.servoReady ? '请使能伺服' : requireReference && axes.some(i => !state.referenced[i]) ? '请在 REF 模式完成各轴回参考点' : requireReference && scene.doorOpen ? '请关闭舱门后循环启动' : '';
  if (error) { toast(error); return false; }
  return true;
}

function modelMotionReady(points, next = '') {
  let error;
  try {
    const limits = settings.machineAxisLimits?.[scene?.modelId];
    if (limits && Object.keys(limits).length) {
      const tool = scene.tool.userData;
      const fiveAxis = isFiveAxisSystem(state.system);
      validateMachineAxisMotion(points, limits, {
        machineOrigin: fiveAxis ? effectiveMachineOrigin() : null,
        interpolatePose: fiveAxis ? fiveAxisMachineConfiguration().kinematics.interpolatePose : null,
        initialRotary: currentRotaryPosition(),
        physicalShift: isMillSystem(state.system) ? [0, 0, tool.physicalLength || 0] : [tool.physicalX || 0, 0, tool.physicalZ || 0],
        toolChangeLiftMm: isMillSystem(state.system) ? MILL_TOOL_CHANGE_LIFT_MM : 0,
      });
    }
    error = scene?.validateModelMotion?.(points);
  } catch (failure) { error = failure.message; }
  if (!error) return true;
  state.alarm = error;
  if (next) state.operateRecovery = { alarm:error, next };
  state.cncScreen = 'ALARM';
  toast(error);
  renderCNCscreen();
  return false;
}

function applyExecutionState(point) {
  if (!point || point.anchor) return;
  const block = state.blocks[point.block];
  if (block && state.executedBlock !== block.id) {
    state.executedBlock = block.id;
    if (block.data) state.controllerData = { ...block.data, variables: Object.fromEntries(Object.entries(block.variables || {}).filter(([key]) => Number(key) < 1000)) };
    const messages = (block.events || []).filter(event => event.type === 'message');
    // 一个程序块内按源代码顺序执行 MSG；空 MSG() 清除当前控制器消息。
    if (messages.length) state.controllerMessage = messages.at(-1).value || '';
    // 面板干预保持到下一条明确的 M 指令，避免恢复插补时重新启动已手动停止的主轴。
    if (block.events.some(event => ['spindle', 'end'].includes(event.type))) delete state.auxOverride.spindle;
    if (block.events.some(event => ['coolant', 'end'].includes(event.type))) delete state.auxOverride.coolant;
  }
  point.commandSpindle ??= point.spindle;
  point.commandCoolant ??= point.coolant;
  point.spindle = state.auxOverride.spindle ?? point.commandSpindle;
  point.coolant = state.auxOverride.coolant ?? point.commandCoolant;
  if (scene.isToolChanging?.()) {
    // 换刀交换期间主轴和冷却保持关闭；暂停/继续不会被点状态重新打开。
    state.spindleOn = false;
    state.coolantOn = false;
    scene.setSpindleRunning(false);
    scene.setCoolant(false);
    return 'tool-change';
  }
  state.spindleOn = !!point.spindle;
  state.spindleDirection = point.spindle || state.spindleDirection;
  if (point.modal) state.modal = { ...point.modal, spindle: point.spindle, coolant: point.coolant };
  state.commandRpm = point.rpm || state.modal.rpm;
  state.coolantOn = !!point.coolant;
  scene.setSpindleDirection(state.spindleDirection);
  scene.setSpindleSpeed(state.commandRpm * state.spindleOverride / 100);
  scene.setSpindleRunning(state.spindleOn);
  scene.setCoolant(state.coolantOn);
  const visualKey = toolVisualKey(point);
  const changingTool = point.toolChange && point.toolChange.toTool !== scene.mountedTool;
  if (!changingTool && state.visualToolKey === visualKey) return true;
  const toolGeometry = point.toolGeometry || { ...state.controllerData.tools[point.tool], radius: point.toolRadius, physicalLength: point.toolLength };
  if (changingTool) {
    const started = scene.beginToolChange({ fromTool: point.toolChange.fromTool, toTool: point.tool, geometry: toolGeometry });
    if (!started) {
      state.alarm = `刀号 T${point.tool} 超出当前 CAD 刀库容量或换刀状态不可用`;
      state.cncScreen = 'ALARM';
      renderCNCscreen();
      return false;
    }
    state.visualToolKey = visualKey;
    return 'tool-change';
  }
  scene.makeTool(point.tool, toolGeometry);
  state.visualToolKey = visualKey;
  return true;
}

function inspectExecutionSegmentCollision(points, segmentIndex) {
  const turning = state.system === 'turn';
  if (state.machineLock || state.referenceReturn || (!turning && (!scene?.voxelMode && !scene?.millSurface && !scene?.fixtureBoxes?.length))) return null;
  let checked;
  try {
    checked = checkedCollisionSegments.get(points);
    const stock = turning ? scene.turnProfile : scene.voxelStock || scene.millSurface;
    const revision = stock?.restorationRevision ?? stock?.revision;
    const components = turning ? scene.turnToolHolder : scene.tool.userData.nonCuttingProfile;
    if (!checked || checked.stock !== stock || checked.revision !== revision ||
        checked.components !== components || checked.modelId !== scene.modelId || checked.fixtures !== scene.fixtureBoxes || checked.dryRun !== state.dryRun) {
      checked = { segment: null, stock, revision, components, modelId: scene.modelId, fixtures: scene.fixtureBoxes,
        dryRun: state.dryRun,
        interpolatePose: isFiveAxisSystem(state.system) ? fiveAxisMachineConfiguration().kinematics.interpolatePose : null };
      checkedCollisionSegments.set(points, checked);
    }
    if (checked.segment === segmentIndex) return null;
    // 一帧可跨多个程序段。车削碰撞用已提交的前段轮廓，按需要在检查前同步。
    if ((turning || scene.millSurface) && !state.dryRun && scene.cutProgress * (points.length - 1) < segmentIndex - 1e-7) {
      scene.updateMaterialRemoval(points, segmentIndex / (points.length - 1), scene.mountedTool);
    }
    const first = points[segmentIndex], last = points[segmentIndex + 1];
    const trace = scene.voxelTrace;
    const start = trace && performance.now();
    const result = turning ? scene.inspectTurningToolSweep(first, last, { cutting: !state.dryRun })
      : scene.inspectNonCuttingToolSweep(first, last, { interpolatePose: checked.interpolatePose, cutting: !state.dryRun });
    trace?.add('collision', start, { ...scene.voxelGpu?.run?.traceCommit, segmentIndex, status: result.status,
      cutProgress: scene.cutProgress, displayedProgress: scene.voxelDisplayedProgress });
    if (result.status === 'clear') checked.segment = segmentIndex;
    return result;
  } catch (error) {
    return { status: 'unavailable', reason: error.message };
  }
}

function stopForToolStockCollision(segmentIndex, result) {
  state.collisionStop = true;
  const point = state.points[segmentIndex + 1];
  const sourceLine = Number.isInteger(point?.line) ? point.line + 1 : '?';
  const contact = result.collision?.contacts?.[0];
  const millSurfaceContact = result.collision?.target === 'mill-stock';
  const componentName = { cutter: '切削刃', shank: '刀杆', holder: '刀柄' }[contact?.component] ||
    contact?.component || '非切削部件';
  state.collisionReport = {
    sourceLine, segmentIndex, status: result.status,
    method: result.method || result.collision?.method || null, target: result.collision?.target || 'stock',
    fraction: result.fraction ?? null, sampleIndex: result.sampleIndex ?? null,
    sampleCount: result.sampleCount ?? null,
    voxelResolutionMm: ['fixture', 'turn-stock'].includes(result.collision?.target) ? null : result.collision?.voxelResolutionMm ?? scene.voxelStock?.resolution ?? null,
    surfaceResolutionMm: result.collision?.surfaceResolutionMm ?? null,
    contact: contact ? structuredClone(contact) : null,
    reason: result.reason || null,
  };
  const location = contact?.positionMm?.map(value => value.toFixed(2)).join(', ');
  state.alarm = result.status === 'collision'
    ? millSurfaceContact
      ? `第 ${sourceLine} 行三轴高度场碰撞筛查发现刀具${componentName}与剩余毛坯的接触候选（${state.collisionReport.surfaceResolutionMm} mm 网格）${location ? `，工件坐标 ${location} mm` : ''}`
      : `第 ${sourceLine} 行体素碰撞筛查发现刀具${componentName}与剩余毛坯的接触候选（${state.collisionReport.voxelResolutionMm} mm 分辨率）${location ? `，工件坐标 ${location} mm` : ''}`
    : `第 ${sourceLine} 行刀具与毛坯碰撞校验未完成：${result.reason || '碰撞几何不可用'}`;
  if (result.collision?.target === 'fixture' && contact) {
    const part = { cutter: '切削刃', shank: '刀杆', holder: '刀柄' }[contact.component];
    state.alarm = `第 ${sourceLine} 行：刀具${part}包络与矩形夹具 ${contact.fixtureNumber} 有接触候选，刀尖工件坐标 ${contact.tipPositionMm.map(n => n.toFixed(2)).join(', ')} mm`;
  }
  if (result.collision?.target === 'turn-stock' && contact) {
    const part = contact.component === 'turn-tool-clamp' ? '压板' : '刀杆';
    state.alarm = `第 ${sourceLine} 行车床${part}与剩余毛坯有接触候选，轴向 Z${contact.positionMm[2].toFixed(2)} mm，径向重叠 ${contact.penetrationMm.toFixed(3)} mm。`;
  }
  const next = state.system === 'turn' ? '请按 RESET，核对车刀、车削轮廓与退刀轨迹。'
    : '请按 RESET 停止当前通道，核对刀具刃长、刀杆/刀柄尺寸、毛坯、夹具和刀路后重新运行。';
  state.operateRecovery = { alarm: state.alarm, next };
  state.cncScreen = 'ALARM';
  toast(`${state.alarm}。${next}`);
  renderCNCscreen();
}

function checkExecutionSetup(text, mdi) {
  const impeller = !mdi && isFiveAxisSystem(state.system) && text.match(/^%_N_DMU75_IMPELLER_(FULL|ROUGH|SEMI|FINISH)_SIM_MPF\s*$/mi);
  if (impeller) {
    const close = (value, expected) => Number.isFinite(Number(value)) && Math.abs(Number(value) - expected) < 1e-6;
    const mismatches = [];
    if (!IMPELLER_STOCK_DIMENSIONS.every((value, index) => close(scene.stockDimensions[index], value)) || scene.stockShape !== impellerShape) mismatches.push('AP238 叶轮预成形毛坯');
    if (![0, 1, 2].every(index => close(state.controllerData.workOffsets[54]?.[index], 0))) mismatches.push('G54 的 X、Y、Z 均为 0');
    const required = {
      7: { shape: 'bull', radius: 5, cornerRadius: 2 },
      9: { shape: 'bull', radius: 4, cornerRadius: 2 },
      8: { shape: 'taper-ball', radius: 3.7958585, ballRadius: 4, taperAngle: 3 },
      10: { shape: 'taper-ball', radius: 2.8468935, ballRadius: 3, taperAngle: 3 },
    };
    let toolCode = text.replace(/;.*$/gm, '');
    let previousToolCode;
    do { previousToolCode = toolCode; toolCode = toolCode.replace(/\([^()]*\)/g, ''); } while (toolCode !== previousToolCode);
    // 与解释器接受的T字格式一致，支持N号、同段M6、等号和命名数字刀具。
    const usedTools = [...new Set([...toolCode.matchAll(/T\s*=?\s*(?:"T?(\d+)"|(\d+(?:\.\d+)?))/gi)].map(match => Number(match[1] ?? match[2])))];
    for (const number of usedTools) {
      const tool = state.controllerData.tools[number], expected = required[number];
      if (!expected || !tool || tool.shape !== expected.shape || !close(tool.physicalLength ?? 0, 0) ||
          (!scene.stockSweepOnly && !(Number(tool.cuttingLength) > 0)) ||
          Object.entries(expected).some(([key, value]) => key !== 'shape' && !close(tool[key], value))) {
        mismatches.push(`T${number} 的源刀具形状、尺寸、刃长及仿真刀长差`);
      }
    }
    if (mismatches.length) {
      const phase = { FULL: '完整加工顺序', ROUGH: '粗加工', SEMI: '半精加工', FINISH: '精加工' }[impeller[1].toUpperCase()];
      state.alarm = `叶轮仿真装夹参数不符：${mismatches.join('；')}`;
      const next = `请先配置${phase}叶轮所需的预成形毛坯、G54 原点和 T7/T9/T8/T10 刀表，再上电、使能伺服并回参考点后运行。`;
      state.operateRecovery = { alarm: state.alarm, next };
      toast(next); renderCNCscreen(); return false;
    }
  }
  if (!mdi && isFiveAxisSystem(state.system) && /^%_N_DMU75_R50_(AIR|FIN)_SIM_MPF\s*$/mi.test(text)) {
    const ball = state.controllerData.tools[2];
    const steps = [];
    if (Math.abs(scene.stockDimensions[2]-30) > 1e-6) steps.push('在“工件与坐标”把毛坯高度设为 30 mm');
    if (state.controllerData.workOffsets[54].some(v => Math.abs(v) > 1e-6)) steps.push('在“参数 → 零点偏移”将 G54 的 X、Y、Z 设为 0');
    if (!ball || (ball.shape || 'ball') !== 'ball' || Math.abs(ball.radius-3) > 1e-6) steps.push('在“刀具”将 T02 设为球头、半径 3 mm 并保存');
    if (steps.length) {
      state.alarm = 'R50 示例的装夹参数与当前设置不同';
      const next = '先' + steps.join('，再') + '，然后按 CYCLE START。';
      state.operateRecovery = {alarm:state.alarm,next};
      toast(next); renderCNCscreen(); return false;
    }
  }
  return true;
}

function acceptExecution(result, text, mdi, validated = false) {
  const next = isFiveAxisSystem(state.system) ? (mdi
    ? '先在 MACHINE 页的 MDA 程序框修正报警所指的程序段，再按 CYCLE START。'
    : '先按 PROGRAM 打开当前主程序，修正报警所指的程序段并保存，再返回 MACHINE 按 CYCLE START。') : '';
  if (result.issue) {
    state.alarm = result.issue;
    if (next) state.operateRecovery = { alarm:result.issue, next };
    state.cncScreen = 'ALARM'; toast(next ? `${result.issue}　${next}` : result.issue); renderCNCscreen(); return false;
  }
  if (!validated && !modelMotionReady(result.points, next)) return false;
  state.controllerMessage = '';
  if (next && state.operateRecovery) {
    if (state.alarm === state.operateRecovery.alarm) state.alarm = '';
    state.operateRecovery = null;
  }
  if (mdi) {
    state.mdiReturn = { points: state.points, blocks: state.blocks };
    state.mdiSource = text;
  }
  const startRotary = currentRotaryPosition();
  state.executionStart = {
    position: [...currentPosition()], rotary: { ...startRotary },
    modal: { ...structuredClone(state.modal), a: startRotary.A, c: startRotary.C,
      tool: Number(scene?.mountedTool) || state.modal.tool || 1 },
    tools: structuredClone(state.controllerData.tools),
    workOffsets: structuredClone(state.controllerData.workOffsets),
    ...(isFiveAxisSystem(state.system) ? { machineOrigin: effectiveMachineOrigin() } : {}),
    blockSkip: state.blockSkip,
  };
  state.resumeProgress = null;
  state.compiled = result; state.blocks = result.blocks; state.points = result.points;
  if (!mdi && isFiveAxisSystem(state.system)) {
    // 执行轨迹替代预览，释放大型程序此前的点对象，避免会话内保留两份完整刀路。
    state.sourcePoints = result.points;
    programs[state.system] = { text: state.text, name: state.name, points: result.points, issue: result.issue };
  }
  state.progress = 0; state.elapsed = 0; state.manual = false; state.executedBlock = -1;
  state.executionPrepared = true; scene.setPath(state.points, { preserveMaterial: mdi || isFiveAxisSystem(state.system) }); updateCoordinates(); return true;
}

function prepareExecution(text = state.text, mdi = false) {
  if (!checkExecutionSetup(text, mdi)) return false;
  return acceptExecution(compile(text, { start: currentPosition(), events: true, modal: state.modal }), text, mdi);
}

async function prepareLongSiemensProgram() {
  const text = state.text;
  if (!checkExecutionSetup(text, false)) return;
  const options = sinumerikOptions({ modal: state.modal });
  const signature = JSON.stringify(options);
  const request = startPreparation = new AbortController();
  state.preparing = true;
  const { signal } = request;
  const active = () => startPreparation === request && state.text === text &&
    isFiveAxisSystem(state.system) && state.controlMode === 'AUTO' && !operateStartReason(state, scene) &&
    signature === JSON.stringify(sinumerikOptions({ modal: state.modal }));
  $('#run-state-text').textContent = '正在准备程序';
  $('#play span').textContent = '取消准备';
  if ($('#cnc-screen-content')) renderCNCscreen();
  updateModelControls();
  try {
    const { kinematics } = fiveAxisMachineConfiguration();
    const result = await interpretSinumerikAsync(text, { ...JSON.parse(signature), machineKinematics: kinematics, signal });
    if (!active()) return;
    // 分段校验长刀路，仍检查每个点的滑座位置和换刀抬升范围。
    if (!result.issue) {
      for (const slice of machineMotionSlices(result.points)) {
        if (startPreparation !== request) return;
        if (!modelMotionReady(slice.points,
          '先打开当前主程序修正坐标或刀长，再返回 MACHINE 按 CYCLE START。')) return;
        if (slice.hasMore) {
          if (typeof globalThis.scheduler?.yield === 'function') await globalThis.scheduler.yield();
          else await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
    }
    if (!active()) return;
    if (acceptExecution(addSinumerikState(result), text, false, !result.issue)) {
      startPreparation = null;
      state.preparing = false;
      setRunning(true);
    }
  } catch (error) {
    if (!signal.aborted) {
      state.alarm = `程序准备失败：${error.message}`;
      toast(state.alarm);
      renderCNCscreen();
    }
  } finally {
    if (startPreparation === request) {
      startPreparation = null;
      state.preparing = false;
      if (!state.running) setRunning(false);
      else updateModelControls();
    }
  }
}

function cycleStart() {
  if (state.running) return;
  if (startPreparation) { toast('正在准备当前程序，请稍候。'); return; }
  if (isFiveAxisSystem(state.system)) {
    const reason = operateStartReason(state, scene);
    if (reason) { toast(reason); return; }
  } else if (!motionReady()) return;
  if (!['AUTO', 'MDI'].includes(state.controlMode)) { toast(`循环启动需要 AUTO 或 ${modeCaption('MDI',state.system)} 模式`); return; }
  if (state.controlMode === 'MDI') { runMdiBlock(); return; }
  if (state.progress >= 1) invalidateExecution();
  if (!state.executionPrepared && isFiveAxisSystem(state.system) && state.text.length > persistentProgramLimit) {
    void prepareLongSiemensProgram();
    return;
  }
  if (!state.executionPrepared && !prepareExecution()) return;
  setRunning(true);
}

function trajectoryPointPair(progress) {
  if (!state.points.length) return null;
  const index = progress * (state.points.length - 1);
  const firstIndex = Math.floor(index), secondIndex = Math.min(Math.ceil(index), state.points.length - 1);
  return { first: state.points[firstIndex], second: state.points[secondIndex], fraction: index - firstIndex };
}

function currentTrajectoryPose(progress = state.progress) {
  const pair = trajectoryPointPair(progress);
  if (!pair) return null;
  // G601/G602 的附加到位停留由 DMU 75 运动学统一折算，避免场景与面板使用不同的时间比例。
  const { kinematics } = fiveAxisMachineConfiguration();
  const fraction = kinematics.motionFraction(pair.second, pair.fraction);
  return kinematics.interpolatePose(pair.first, pair.second, fraction);
}

function currentWorkPosition() {
  const progress = state.displayedVoxelProgress ?? state.progress;
  const pair = !state.manual && state.executionPrepared ? trajectoryPointPair(progress) : null;
  const modal = pair?.second.modal || state.modal;
  const offset = state.controllerData.workOffsets[modal.workSystem] || [0, 0, 0];
  const point = currentPosition(progress);
  const inPart = modal.tcp || modal.cycleFrame?.active
    ? fiveAxisMachineConfiguration().kinematics.partTipFromMachineTip(point, currentRotaryPosition(progress), Number(settings.stock?.[2]) || 30)
    : point;
  const local = inPart.map((value, axis) => value - offset[axis]);
  // 解释器按 cycleFrame * programFrame * 程序坐标生成机床位置，读数时按逆序撤销两层框架。
  const cycleLocal = modal.cycleFrame?.active ? inverseFrame(modal.cycleFrame, local) : local;
  return modal.programFrame ? inverseFrame(modal.programFrame, cycleLocal) : cycleLocal;
}

function currentPosition(progress = state.progress) {
  if (state.machineLock && state.lockedPosition) return [...state.lockedPosition];
  if (state.manual || !state.points.length) return [...state.manualPosition];
  if (isFiveAxisSystem(state.system)) return currentTrajectoryPose(progress).point;
  const pair = trajectoryPointPair(progress);
  return interpolateVector(pair.first.p, pair.second.p, pair.fraction);
}

function currentRotaryPosition(progress = state.progress) {
  if (state.machineLock && state.lockedRotary) return { ...state.lockedRotary };
  if (state.manual || !state.points.length) return { A: 0, B: 0, C: 0, ...state.manualRotary };
  if (isFiveAxisSystem(state.system)) return currentTrajectoryPose(progress).rotary;
  const pair = trajectoryPointPair(progress);
  const previous = pair.first.rotary || { A: 0, B: 0, C: 0 };
  const next = pair.second.rotary || previous;
  return Object.fromEntries(['A','B','C'].map(axis => [axis, previous[axis] + (next[axis] - previous[axis]) * pair.fraction || 0]));
}

function toast(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => $('#toast').classList.remove('visible'), 4200);
}

function persist() {
  let saved = true;
  try { localStorage.setItem(settingsKey, JSON.stringify(settings)); state.settingsStorageWarning = ''; }
  catch (error) {
    state.settingsStorageWarning = error.message || '本地存储不可写';
    toast('配置已在本次会话应用；本地存储空间不足，请导出工作区保存。');
    saved = false;
  }
  updateConfiguration();
  return saved;
}

function updateConfiguration() {
  const activeTool = scene?.mountedTool || state.modal.tool || 1;
  state.displayedTool = activeTool;
  const edge = isFiveAxisSystem(state.system) && state.modal.tool === activeTool ? physicalToolEdge(state.modal) : 1;
  state.displayedToolEdge = edge;
  const tool = toolEdgeData(state.controllerData.tools[activeTool], edge);
  const turning = state.system === 'turn';
  const radius = Number(tool.radius) || 0;
  const number = 'T' + String(activeTool).padStart(2,'0');
  const name = toolDisplayName(activeTool, tool);
  const diameter = Number((radius * 2).toFixed(3));
  let stockSize = settings.stock.join(' × ');
  if (turning) stockSize = `Ø ${settings.turnStock.join(' × ')}`;
  else if (scene?.stockShape === CUSTOM_STOCK_SHAPE && settings.customStock) stockSize = `${settings.customStock.name} · ${stockSize}`;
  else if (scene?.stockShape === impellerShape) stockSize = 'AP238 预成形毛坯';
  else if (settings.stockShape === 'cylinder') stockSize = `Ø ${settings.stock[0]} × ${settings.stock[2]}`;
  const removal = scene?.inspectMaterialRemoval();
  const stockMode = isFiveAxisSystem(state.system) ? settings.sweepOnly ? ' · 仅刀路联动' :
    ` · 三维去料${removal?.voxelResolutionMm ? ` · ${removal.voxelResolutionMm.toFixed(2)} mm` : ''}` : '';
  $('#stock-summary').textContent = `${settings.material} · ${stockSize}${stockMode}`;
  $('#tool-summary').textContent = `${number} · ${turning ? 'R ' + radius : 'Ø ' + diameter} ${name}`;
  $('.tool-number').textContent = number;
  $('#tool-name').textContent = name;
  $('#tool-dimensions').textContent = turning ? `刀尖半径 ${radius} mm · 方位 ${tool.orientation || 3}` : `直径 ${diameter} mm · 4 刃`;
  $('#tool-radius').innerHTML = `${radius.toFixed(3)} <small>mm</small>`;
  $('#tool-id').textContent = number;
  $('.cutter-illustration').classList.toggle('turning', state.system === 'turn');
  if (scene) {
    const finishes = { '铝合金': [0xbac5cf, .75, .34], '钢': [0x82929e, .85, .3], 'Ti6Al4V': [0x92969f, .78, .4], '工程塑料': [0xd5d2c8, .05, .6] };
    const [color, metalness, roughness] = finishes[settings.material] || finishes['铝合金'];
    scene.materials.stock.color.set(color);
    Object.assign(scene.materials.stock, { metalness, roughness });
    scene.voxelMaterial.color.set(color);
    Object.assign(scene.voxelMaterial, { metalness: metalness * .75, roughness: Math.max(.42, roughness) });
  }
}

function renderCode() {
  const mda = isFiveAxisSystem(state.system) && state.mdiReturn && !state.referenceReturn;
  const lines = programLines(mda ? state.mdiSource : state.text);
  // 代码卡只显示当前位置附近，完整文件在编辑面板中可读写。
  const visibleProgress = !state.manual && !state.dryRun && !state.machineLock
    ? (state.displayedVoxelProgress ?? state.progress) : state.progress;
  const pointIndex = Math.floor(visibleProgress * Math.max(0, state.points.length - 1));
  const currentLine = state.points[pointIndex]?.line || 0;
  const start = Math.max(0, currentLine - 4);
  $('#code-window').innerHTML = lines.slice(start, start + 11).map((line, offset) => {
    const index = start + offset;
    const html = escapeHtml(line).replace(/\b(G\d+(?:\.\d+)?)/g, '<span class="gcode">$1</span>').replace(/\b(M\d+)/g, '<span class="mcode">$1</span>');
    return `<div class="code-line ${index === currentLine ? 'current' : ''}" data-line="${index}"><span>${String(index + 1).padStart(3, '0')}</span><code>${html || ' '}</code></div>`;
  }).join('');
  $('#line-label').textContent = `${state.running ? '回放' : '就绪'} · 第 ${currentLine + 1} 行`;
  $('#program-name').textContent = mda ? 'MDA' : state.name;
  const baseMeta = state.name === 'EX10.cnc'
    ? '标准三轴加工样例'
    : (state.system === 'turn' && state.name === 'TURNING.cnc' ? '车削界面演示轨迹' : `${lines.length} 行 · 本地程序`);
  const cutting = scene?.inspectMaterialRemoval();
  let cutMeta = '· 待切削';
  if (cutting?.sweepOnly) cutMeta = '· 仅刀路联动（不去料）';
  else if (isFiveAxisSystem(state.system)) {
    cutMeta = cutting?.displayedRemovedVoxels > 0
      ? `· 已去料 ${cutting.displayedRemovedVolumeMm3.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} mm³`
      : '· 三维去料待切削';
  } else if (!cutting?.stockFitsPath) cutMeta = '· 刀路超出毛坯';
  else if (cutting?.maxDepthMm > .05) cutMeta = `· 已去料 ${cutting.maxDepthMm.toFixed(1)} mm`;
  else if (state.name === 'EX10.cnc') cutMeta = '· 刀路未进入毛坯';
  const sessionOnly = sessionPrograms[state.system]?.[state.name] !== undefined;
  const backend = cutting?.gpuError ? '已切换 CPU 去料'
    : cutting?.materialBackend ? `${cutting.materialBackend === 'native-cuda' ? '原生 CUDA' : '原生 CPU'}${cutting.nativeStockVersion === null ? '就绪' : '去料'}`
      : cutting?.gpuBatches ? 'CUDA 去料' : cutting?.gpuAvailable ? 'CUDA 就绪' : cutting?.voxelMode ? 'CPU 去料' : '';
  $('#program-meta').textContent = `${baseMeta} ${cutMeta}${backend ? ` · ${backend}` : ''}${sessionOnly ? ' · 超大程序仅本次会话，重启请重新打开' : ''}`;
  if ($('#cnc-screen-content')) renderCNCscreen();
}

function renderCNCscreen() {
  syncMachineAudio();
  const target = $('#cnc-screen-content');
  if (!target) return;
  if (target.closest('.sinumerik-console')) { refreshOperate(); return; }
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
  const rotary = currentRotaryPosition();
  const position = [...displayedMachinePosition(), rotary.A, rotary.C];
  const siemens = isFiveAxisSystem(state.system);
  const axisLabels = axisSet(state.system);
  const axisIndexes = referenceIndexes(state.system);
  $('#cnc-live-axes').textContent = axisLabels.map((axis, index) => `${axis} ${position[axisIndexes[index]].toFixed(3)}${index > 2 ? "°" : ""}`).join('  ·  ');
  $('#cnc-live-motion').textContent = scene.cuttingActive ? '切削中' : state.spindleOn ? `主轴 ${Math.round(scene.spindleRpm)} rpm` : state.running ? '轴移动' : '主轴停止';
  const offset = state.controllerData.workOffsets[state.modal.workSystem].map((v,i) => v + (state.modal.localShift?.[i] || 0));
  const compensation = activeCompensation();
  const axisValues = axisIndexes.map(index => position[index] - (offset[index] || 0) - (compensation[index] || 0));
  const relativeValues = axisIndexes.map(index => position[index] - (state.zeroPosition[index] || 0));
  const currentPoint = Math.floor(state.progress * Math.max(0, state.points.length - 1));
  const currentLine = state.points[currentPoint]?.line || 0;
  const sourceLines = programLines();
  const programFocus = state.controlMode === 'EDIT' ? state.editLine : state.controlMode === 'AUTO' && state.searchLine !== null ? state.searchLine : currentLine;
  const programStart = Math.max(0, programFocus - 4);
  const activeRpm = Math.round((state.commandRpm || state.modal.rpm) * state.spindleOverride / 100);
  const payload = {
    POS: `<div class="cnc-position-pages">${(siemens ? [['absolute', 'WCS 工件', 'target'], ['machine', 'MCS 机床', 'navigation']] : [['absolute', '绝对', 'target'], ['relative', '相对', 'move-diagonal'], ['machine', '机械', 'navigation']]).map(([page, label, icon]) => `<button class="cnc-position-page ${state.positionPage === page ? 'selected' : ''}" data-position-page="${page}"><i data-lucide="${icon}"></i>${label}</button>`).join('')}</div><div class="cnc-coordinate-head"><span>轴</span><span>${siemens ? '实际位置 mm / °' : '坐标值 mm'}</span><span>零点偏移</span></div>${axisLabels.map(axis => `<div class="cnc-coordinate-row"><strong>${axis}</strong><span data-position-value="${axis}">0.000</span><span data-zero-value="${axis}">0.000</span></div>`).join('')}<div class="cnc-screen-footer"><span>G${state.modal.workSystem}</span><span id="cnc-feed-status">F ${state.speed}%</span><span id="cnc-rpm-status">S ${activeRpm}</span><span>T${String(state.modal.tool).padStart(2,'0')}</span></div>`,
    PROG: `<div class="cnc-program-heading"><span>${escapeHtml(state.name)}</span><span>${sourceLines.length} 行 · ${state.editAction}</span></div><pre class="cnc-program-screen">${sourceLines.slice(programStart, programStart + 8).map((line, index) => { const lineIndex = programStart + index; const selected = state.controlMode === 'EDIT' ? lineIndex === state.editLine : state.controlMode === 'AUTO' && lineIndex === state.searchLine; return `<button class="cnc-program-line ${selected ? 'selected' : ''}" data-edit-line="${lineIndex}">${String(lineIndex + 1).padStart(4, '0')} ${escapeHtml(line) || ' '}</button>`; }).join('')}</pre><div class="cnc-editor-buffer"><span>${state.controlMode === 'AUTO' ? '搜索缓冲' : '待输入'}</span><code>${escapeHtml(state.controlMode === 'EDIT' ? state.editBuffer : state.controlMode === 'AUTO' ? state.searchBuffer : state.mdiBuffer) || '—'}</code></div>`,
    OFFSET: offsetScreen(),
    MACRO: `<div class="cnc-program-heading"><span>公共/局部宏变量</span><span>变量立即用于下一次解释</span></div><form id="macro-form" class="cnc-data-form"><label>变量号<input id="macro-number" type="number" min="1" max="999" value="100"></label><label>数值<input id="macro-value" type="number" step="any" value="0"></label><button type="submit"><i data-lucide="save"></i>写入变量</button></form><div class="macro-values">${[...new Set([1, 2, 3, 100, 101, 500, ...Object.keys(state.controllerData.variables).map(Number)])].sort((a,b) => a-b).slice(0, 50).map(n => `<div><b>#${n}</b><span>${state.controllerData.variables[n] ?? '空'}</span></div>`).join('')}</div>`,
    SYSTEM: `<div class="cnc-system-screen"><div><span>系统型号</span><strong>${controllerLabel(state.system)}</strong></div><div><span>工作方式</span><strong>${modeCaption(state.controlMode, state.system)}</strong></div><div><span>轴伺服</span><strong>${state.servoReady ? 'READY' : 'OFF'}</strong></div><div><span>机床电源</span><strong>${state.machinePower ? 'ON' : 'OFF'}</strong></div><div><span>运行状态</span><strong>${state.emergencyStop ? '急停' : state.running ? '循环运行' : state.mdiReturn ? 'MDI暂停' : '就绪'}</strong></div><div><span>附加状态</span><strong>${[state.dryRun && '空运行', state.machineLock && '机床锁定', state.blockSkip && '跳段'].filter(Boolean).join(' · ') || '无'}</strong></div></div>`,
    MESSAGE: `<div class="cnc-system-screen"><div><span>当前程序</span><strong>${escapeHtml(state.name)}</strong></div><div><span>运行方式</span><strong>${modeCaption(state.controlMode, state.system)}</strong></div><div><span>程序行</span><strong>N${String(currentLine + 1).padStart(4, '0')}</strong></div><div><span>控制器消息</span><strong>${escapeHtml(state.controllerMessage || (state.alarm ? '报警待复位' : state.running ? '循环加工中' : '无未读消息'))}</strong></div><div><span>进给 / 快移</span><strong>F ${state.speed}% / ${state.rapidOverride}%</strong></div><div><span>主轴</span><strong>${state.spindleOn ? `${state.spindleDirection > 0 ? '正转' : '反转'} · ${activeRpm} rpm` : '停止'}</strong></div></div>`,
    ALARM: `<div class="cnc-alarm-screen"><i data-lucide="${state.alarm ? 'triangle-alert' : 'circle-check'}"></i><div><strong>${state.alarm ? escapeHtml(state.alarm) : '无活动报警'}</strong><span>${state.alarm ? (state.emergencyStop ? '释放急停后按复位，并重新使能伺服。' : '检查状态并按复位清除提示。') : '机床及伺服状态正常。'}</span></div><button id="cnc-alarm-reset" aria-label="复位报警"><i data-lucide="rotate-ccw"></i><span>复位报警</span></button></div>`,
  };
  const screenKey = JSON.stringify([
    state.system, state.cncScreen, state.positionPage, state.controlMode, state.name,
    state.text.length, ['PROG', 'MESSAGE'].includes(state.cncScreen) ? (state.controlMode === 'EDIT' ? state.editLine : currentLine) : null,
    state.controlMode === 'EDIT' ? state.editBuffer : state.controlMode === 'AUTO' ? state.searchBuffer : state.mdiBuffer, state.searchLine, state.editAction,
    state.alarm, state.controllerMessage, state.emergencyStop, state.running, state.mdiReturn !== null,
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
      target.querySelector(`[data-zero-value="${axis}"]`).textContent = (state.positionPage === 'relative' ? (state.zeroPosition[axisIndexes[index]] || 0) : state.positionPage === 'absolute' ? (offset[axisIndexes[index]] || 0) : 0).toFixed(3);
    });
    $('#cnc-feed-status').textContent = `F ${state.speed}%`;
    $('#cnc-rpm-status').textContent = `S ${activeRpm}`;
  }
  $$('[data-position-page]').forEach(button => button.classList.toggle('selected', button.dataset.positionPage === state.positionPage));
  $$('.cnc-screen-tab').forEach(button => button.classList.toggle('selected', button.dataset.screen === state.cncScreen));
  $$('.cnc-mode-key').forEach(button => button.classList.toggle('selected', button.dataset.mode === state.controlMode));
  $('#cnc-mode-indicator').textContent = modeCaption(state.controlMode, state.system);
  $('#cnc-message').textContent = state.alarm || state.controllerMessage || (state.running ? '程序运行中' : !state.machinePower ? '机床电源 OFF' : !state.servoReady ? '等待伺服使能' : referenceIndexes(state.system).some(i => !state.referenced[i]) ? '请回参考点' : '就绪');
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
  $('#cnc-cycle-start').disabled = state.modelLoading || !state.loaded || state.emergencyStop || !state.machinePower || !state.servoReady || state.resetRequired || !['AUTO', 'MDI'].includes(state.controlMode);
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
  $$('[data-jog]').forEach(button => { button.disabled = (state.modelLoading || !state.loaded || !state.machinePower || !state.servoReady || state.emergencyStop || state.running) || !['JOG','HANDLE','REF'].includes(state.controlMode); });
  const entryBuffer = state.controlMode === 'EDIT' ? state.editBuffer : state.controlMode === 'AUTO' ? state.searchBuffer : state.mdiBuffer;
  $('#mdi-input').value = entryBuffer;
  $('#mdi-input').setAttribute('aria-label', state.controlMode === 'EDIT' ? `编辑第 ${state.editLine + 1} 行 NC 程序` : state.controlMode === 'AUTO' ? '搜索 NC 程序行' : `${modeCaption('MDI', state.system)} 单段输入`);
  $('#mdi-input').disabled = state.running || !['EDIT', 'MDI', 'AUTO'].includes(state.controlMode);
  $('#mdi-input').previousElementSibling.textContent = state.controlMode === 'EDIT' ? `N${String(state.editLine + 1).padStart(4, '0')}` : state.controlMode === 'AUTO' ? 'SRCH' : modeCaption('MDI', state.system);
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

function toolFields() {
  if (isFiveAxisSystem(state.system)) return [['length','长度几何'],['lengthWear','长度磨损'],['radius','刀具半径'],['radiusWear','半径磨损'],['physicalLength','刀具实际长度差（mm）']];
  return isMillSystem(state.system) ? [['length','长度几何 H'],['lengthWear','长度磨损'],['radius','刀具半径 D'],['radiusWear','半径磨损'],['physicalLength','实际刀长差（基准刀=0）']] : [['geometryX','X 几何（直径）'],['geometryZ','Z 几何'],['wearX','X 磨损（直径）'],['wearZ','Z 磨损'],['radius','刀尖半径'],['radiusWear','刀尖磨损'],['orientation','刀尖方位 1–9'],['physicalX','实际 X 几何'],['physicalZ','实际 Z 几何']];
}

// SINUMERIK 刀表把同一把 T 刀的多个 D 刀沿独立保存。D1 沿用旧版顶层字段，
// 其余刀沿只写入 edges，避免编辑备用刀沿时改变当前在位刀具的几何。
function toolEdgeNumbers(tool = {}) {
  const values = Object.keys(tool.edges || {}).map(Number).filter(number => Number.isInteger(number) && number >= 1 && number <= 9999);
  return [...new Set([1, ...values])].sort((left, right) => left - right);
}

function toolEdgeData(tool = {}, edge = 1) {
  const base = { ...tool };
  delete base.edges;
  return { ...base, ...(tool.edges?.[edge] || {}) };
}

function physicalToolEdge(modal) {
  return Number(modal?.d) || Number(modal?.physicalEdge) || 1;
}

function toolVisualKey(point) {
  return `${state.system}:${point.tool}:${point.toolRadius}:${point.toolLength}:${isFiveAxisSystem(state.system) ? physicalToolEdge(point.modal) : 1}`;
}

function offsetScreen() {
  const axes = isMillSystem(state.system) ? [0, 1, 2] : [0, 2];
  const data = state.controllerData;
  if (!data.tools[state.selectedTool]) data.tools[state.selectedTool] = { ...defaultControllerData(isMillSystem(state.system) ? 'mill' : state.system).tools[1], radius:0 };
  const tool = data.tools[state.selectedTool];
  const edgeNumbers = toolEdgeNumbers(tool);
  const edge = edgeNumbers.includes(Number(state.selectedEdge)) ? Number(state.selectedEdge) : 1;
  state.selectedEdge = edge;
  const edgeTool = toolEdgeData(tool, edge);
  const fields = toolFields();
  return `<div class="cnc-offset-tabs"><button data-offset-page="work" class="${state.offsetPage === 'work' ? 'selected' : ''}"><i data-lucide="locate-fixed"></i>工件坐标</button><button data-offset-page="tool" class="${state.offsetPage === 'tool' ? 'selected' : ''}"><i data-lucide="drill"></i>刀具几何/磨损</button></div>${state.offsetPage === 'work' ? `<div class="offset-table"><div><b>坐标系</b>${axes.map(i => `<b>${'XYZ'[i]} mm</b>`).join('')}</div>${(isFiveAxisSystem(state.system) ? [54,55,56,57] : [54,55,56,57,58,59]).map(n => `<div><button data-select-work="${n}" class="${n === state.selectedWork ? 'selected' : ''}"><i data-lucide="locate-fixed"></i>G${n}${n === state.modal.workSystem ? ' ●' : ''}</button>${axes.map(i => `<input aria-label="G${n} ${'XYZ'[i]}偏置" type="number" step="any" value="${data.workOffsets[n][i].toFixed(3)}" data-work-offset="${n}" data-axis-index="${i}">`).join('')}</div>`).join('')}</div>` : `<div class="cnc-tool-selectors"><label class="cnc-tool-selector">${isFiveAxisSystem(state.system) ? '刀具 T' : '补偿号'}<select id="offset-tool">${Array.from({length:isFiveAxisSystem(state.system) ? fiveAxisMachineConfiguration().kinematics.toolTableSize : 400},(_,i)=>i+1).map(n => `<option value="${n}" ${Number(n) === state.selectedTool ? 'selected' : ''}>${String(n).padStart(2,'0')}</option>`).join('')}</select></label><label class="cnc-tool-selector">刀沿 D<select id="offset-edge">${toolEdgeNumbers(tool).map(n => `<option value="${n}" ${n === edge ? 'selected' : ''}>D${n}</option>`).join('')}</select></label></div><div class="tool-offset-fields">${fields.map(([field,label]) => `<label>${label}<input type="number" step="any" aria-label="D${edge} ${label}" data-tool-field="${field}" value="${Number(edgeTool[field]) || 0}"></label>`).join('')}</div>`}<form id="touch-form" class="cnc-touch-form"><strong><i data-lucide="scan-line"></i>接触测量 / 对刀</strong><label>写入<select id="touch-target"><option value="work">G${state.selectedWork} 工件偏置</option>${isFiveAxisSystem(state.system) ? '' : isMillSystem(state.system) ? '<option value="length">当前补偿号刀长 H</option>' : '<option value="geometry">当前补偿号刀具几何</option>'}</select></label><label>测量轴<select id="touch-axis">${axes.map(i => `<option value="${i}">${'XYZ'[i]}</option>`).join('')}</select></label><label>接触点已知坐标<input id="touch-known" type="number" step="any" value="0"></label><button type="submit"><i data-lucide="ruler"></i>测量写入</button><p>JOG/手轮将刀尖移到接触点。铣削填边缘或端面坐标；车削 X 填实测直径，Z 填端面位置。只修改选中轴。</p></form>`;
}

function machineOriginScreen() {
  const origin = effectiveMachineOrigin();
  const custom = validMachineOrigin(state.controllerData.machineOrigin);
  const fields = ['X', 'Y', 'Z'].map((axis, i) => `<label>${axis} mm<input name="origin-${axis}" type="number" step="any" required aria-label="SUPA ${axis} 原点" value="${origin[i]}"></label>`).join('');
  return `<form id="machine-origin-form" class="cnc-touch-form"><strong><i data-lucide="locate-fixed"></i>机床坐标原点（SUPA） · ${custom ? '手动设置' : '当前机床仿真默认'}</strong>${fields}<button type="submit"><i data-lucide="save"></i>保存原点</button>${custom ? '<button type="submit" value="default" formnovalidate><i data-lucide="rotate-ccw"></i>使用仿真默认</button>' : ''}</form>`;
}

function bindOffsetInputs() {
  const machineOriginForm = $('#machine-origin-form');
  if (machineOriginForm) machineOriginForm.onsubmit = event => {
    event.preventDefault();
    if (state.running || state.mdiReturn || (state.executionPrepared && state.progress < 1)) {
      toast('请先结束当前程序或按 RESET，再设置机床坐标原点。');
      return;
    }
    if (event.submitter?.value === 'default') {
      state.controllerData.machineOrigin = null;
    } else {
      const origin = ['X', 'Y', 'Z'].map(axis => machineOriginForm.elements.namedItem(`origin-${axis}`).valueAsNumber);
      if (!validMachineOrigin(origin)) { toast('请输入已核对的 X/Y/Z 机床坐标原点。'); return; }
      state.controllerData.machineOrigin = origin;
    }
    saveControllerData();
    invalidateExecution();
    if (state.text) applyFile(state.name, state.text, { keepPanel: true });
    renderCNCscreen();
    if (!state.issue) toast('机床坐标原点已保存。');
  };
  $$('[data-offset-page]').forEach(b => b.onclick = () => { state.offsetPage = b.dataset.offsetPage; renderCNCscreen(); });
  $$('[data-select-work]').forEach(b => b.onclick = () => { state.selectedWork = Number(b.dataset.selectWork); renderCNCscreen(); });
  if ($('#offset-tool')) $('#offset-tool').onchange = e => {
    state.selectedTool = Number(e.target.value);
    const tool = state.controllerData.tools[state.selectedTool] || {};
    if (!toolEdgeNumbers(tool).includes(Number(state.selectedEdge))) state.selectedEdge = 1;
    renderCNCscreen();
  };
  $$('[data-work-offset]').forEach(input => { input.disabled = state.running; input.onchange = () => {
    if (!Number.isFinite(input.valueAsNumber)) return;
    state.controllerData.workOffsets[input.dataset.workOffset][Number(input.dataset.axisIndex)] = input.valueAsNumber;
    state.workOffset = [...state.controllerData.workOffsets[state.modal.workSystem]]; saveControllerData(); invalidateExecution();
  }; });
  if ($('#offset-edge')) $('#offset-edge').onchange = event => {
    state.selectedEdge = Number(event.target.value) || 1;
    renderCNCscreen();
  };
  $$('[data-tool-field]').forEach(input => { input.disabled = state.running; input.onchange = () => {
    const value = input.valueAsNumber, field = input.dataset.toolField;
    if (!Number.isFinite(value) || (field === 'orientation' && (!Number.isInteger(value) || value < 1 || value > 9))) { toast('补偿数值无效'); renderCNCscreen(); return; }
    const edge = Number(state.selectedEdge) || 1;
    if (!writeTool(state.selectedTool, { [field]: value }, false, edge)) input.value = Number(toolEdgeData(state.controllerData.tools[state.selectedTool], edge)[field]) || 0;
  }; });
  if ($('#touch-form')) $('#touch-form').onsubmit = event => {
    event.preventDefault(); if (state.running || !motionReady()) return;
    const axis = Number($('#touch-axis').value), known = $('#touch-known').valueAsNumber, kind = $('#touch-target').value;
    if (!Number.isFinite(known)) return;
    const machine = currentMachinePosition(), data = state.controllerData, t = data.tools[state.selectedTool];
    const edge = Number(state.selectedEdge) || 1;
    const edgeTool = toolEdgeData(t, edge);
    if (kind === 'work') data.workOffsets[state.selectedWork][axis] = machine[axis] - activeCompensation()[axis] - known;
    else if (kind === 'length') { if (axis !== 2) { toast('刀长测量使用 Z 轴'); return; } writeTool(state.selectedTool, { length: machine[2] - data.workOffsets[state.selectedWork][2] - known - (edgeTool.lengthWear || 0) }, false, edge); }
    else if (axis === 0) writeTool(state.selectedTool, { geometryX: machine[0] - data.workOffsets[state.selectedWork][0] - known - (edgeTool.wearX || 0) }, false, edge);
    else writeTool(state.selectedTool, { geometryZ: machine[2] - data.workOffsets[state.selectedWork][2] - known - (edgeTool.wearZ || 0) }, false, edge);
    state.workOffset = [...data.workOffsets[state.modal.workSystem]]; saveControllerData(); invalidateExecution(); renderCNCscreen();
    toast(`${kind === 'work' ? 'G'+state.selectedWork : 'T'+state.selectedTool+' D'+edge} ${'XYZ'[axis]} 测量已写入`);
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
  if (isFiveAxisSystem(state.system) && state.controlMode === mode) return;
  if (state.running) { toast('程序运行中请先按进给保持'); return; }
  if (startPreparation) setRunning(false);
  if (isFiveAxisSystem(state.system) && !state.referenceReturn && (state.mdiReturn || (state.executionPrepared && state.progress < 1))) {
    toast('当前程序中断中。可按 CYCLE START 继续，或按 RESET 结束后换方式。'); return;
  }
  if (state.mdiReturn) {
    const position = currentPosition();
    state.manualRotary = currentRotaryPosition();
    state.points = state.mdiReturn.points;
    state.blocks = state.mdiReturn.blocks || [];
    state.mdiReturn = null;
    state.manualPosition = position;
    state.manual = true;
    state.progress = 0;
    state.elapsed = 0;
    state.referenceReturn = false;
    invalidateExecution();
    scene.setPath(state.points, { preserveMaterial: isFiveAxisSystem(state.system) });
  }
  state.controlMode = mode;
  if (mode === 'EDIT') { state.cncScreen = 'PROG'; state.editBuffer = ''; }
  if (mode === 'MDI') state.cncScreen = 'PROG';
  renderCNCscreen();
}

function setBlockSkip(enabled) {
  if (state.running) { toast('运行中不能切换跳段'); return; }
  if (isFiveAxisSystem(state.system) && (state.mdiReturn || (state.executionPrepared && state.progress < 1))) {
    toast('通道中断中。请先继续执行或按 RESET。'); return;
  }
  const position = currentPosition();
  state.manualRotary = currentRotaryPosition();
  state.blockSkip = enabled;
  const result = compile();
  state.points = result.points;
  state.sourcePoints = [...result.points];
  state.issue = result.issue;
  invalidateExecution();
  state.progress = 0;
  state.manualPosition = position; state.manual = true;
  scene.setPath(state.points, { preserveMaterial: isFiveAxisSystem(state.system) });
  updateCoordinates();
  renderCode();
}

function executeReferenceReturn(selectedAxis = null) {
  if (state.controlMode !== 'REF' || !motionReady(false)) return;
  if (state.referenceReturn) {
    if (!state.running && state.referenceAxes.includes(selectedAxis)) setRunning(true);
    return;
  }
  if (state.running || state.mdiReturn) return;
  if (isFiveAxisSystem(state.system) && !referenceIndexes(state.system).includes(selectedAxis)) return;
  if (state.machineLock) { toast('解除机床锁定后再执行实际参考点返回'); return; }
  const start = currentPosition();
  const startRotary = currentRotaryPosition();
  const machine = currentMachinePosition();
  const reference = isMillSystem(state.system) ? [0, 0, 50] : [100, 0, 100];
  const home = reference.map((v,i) => v - (machine[i] - start[i]));
  const route = selectedAxis !== null ? [start.map((v,i) => i === selectedAxis ? home[i] : v)] : isMillSystem(state.system)
    ? [[start[0], start[1], home[2]], home]
    : [[home[0], start[1], start[2]], home];
  const axesToHome = selectedAxis === null ? referenceIndexes(state.system) : [selectedAxis];
  const homeRotary = { ...startRotary };
  for (const axis of ['A', 'C']) if (axesToHome.includes('XYZAC'.indexOf(axis))) homeRotary[axis] = 0;
  if (!modelMotionReady([{ p: start, rotary: startRotary }, ...route.map((p, i) => ({ p, rotary: i === route.length - 1 ? homeRotary : startRotary }))])) return;
  state.mdiReturn = { points: state.points, blocks: state.blocks };
  state.referenceReturn = true;
  state.referenceAxes = selectedAxis === null ? referenceIndexes(state.system) : [selectedAxis];
  state.compiled = null;
  state.visualToolKey = null;
  let previous = start;
  state.points = [];
  route.forEach((target, segment) => {
    const segmentStart = previous;
    const samples = Array.from({ length: 9 }, (_, index) => ({
      p: segmentStart.map((value, axis) => value + (target[axis] - value) * (index / 8)), line: segment * 9 + index, rapid: true,
      rotary: Object.fromEntries(['A','B','C'].map(axis => {
        const homing = isFiveAxisSystem(state.system) && state.referenceAxes.includes('XYZAC'.indexOf(axis));
        const fraction = segment === route.length - 1 ? index / 8 : 0;
        return [axis, startRotary[axis] * (homing ? 1 - fraction : 1)];
      })),
      duration: Math.max(.03, Math.hypot(...target.map((v,i) => v-segmentStart[i])) / 800), block: segment,
    }));
    state.points.push(...(segment ? samples.slice(1) : samples));
    previous = target;
  });
  state.manual = false;
  if (!isFiveAxisSystem(state.system)) state.single = false;
  state.progress = 0;
  state.elapsed = 0;
  state.executedBlock = -1;
  scene.setPath(state.points, { preserveMaterial: isFiveAxisSystem(state.system), preservePreview: isFiveAxisSystem(state.system) });
  setRunning(true);
}

function rebuildEditedProgram() {
  const position = currentPosition();
  state.manualRotary = currentRotaryPosition();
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
    toast(preview.issue || `${modeCaption('MDI',state.system)} 输入完成 · 按循环启动执行`);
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
  if (!command) { toast(`${modeCaption('MDI',state.system)} 输入为空`); return; }
  if (!prepareExecution(command, true)) return;
  if (!isFiveAxisSystem(state.system)) state.mdiBuffer = '';
  setRunning(true);
  renderCNCscreen();
}

function bindConsoleAccessories() {
  const accessories = $('.operate-console-accessories') || $('.cnc-console-electrical');
  const soundButton = document.createElement('button');
  soundButton.id = 'cnc-sound'; soundButton.title = '合成机床声音开关';
  soundButton.innerHTML = '<i data-lucide="volume-2"></i><span>声音 ON</span>';
  soundButton.setAttribute('aria-pressed', state.soundEnabled);
  accessories.append(soundButton);
  soundButton.onclick = () => {
    state.soundEnabled = !state.soundEnabled;
    if (state.soundEnabled) ensureMachineAudio();
    syncMachineAudio(); renderCNCscreen();
  };
  const volume = document.createElement('label');
  volume.className = 'cnc-volume-control';
  volume.title = '合成声音音量';
  volume.innerHTML = `<i data-lucide="volume-1"></i><input id="cnc-volume" type="range" min="0" max="100" step="5" value="${state.soundVolume}" aria-label="机床声音音量"><output>${state.soundVolume}%</output>`;
  accessories.append(volume);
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
}

function bindMachineControls() {
  $('#cnc-power')?.addEventListener('click', () => {
    stopJog();
    state.machinePower = !state.machinePower;
    state.resetRequired = true;
    state.referenced.fill(false);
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
  });
  $('#cnc-servo')?.addEventListener('click', () => {
    if (!state.machinePower || state.emergencyStop || state.resetRequired) { toast('接通机床电源、释放急停并按复位后再使能伺服'); return; }
    state.servoReady = !state.servoReady;
    if (!state.servoReady) setRunning(false);
    toast(state.servoReady ? '轴伺服已就绪' : '轴伺服已关闭');
    renderCNCscreen();
  });
  $('#cnc-spindle')?.addEventListener('click', () => {
    if (!state.machinePower || !state.servoReady || state.emergencyStop) { toast('机床电源或伺服未就绪'); return; }
    if(!state.spindleOn && scene.doorOpen){toast('请关闭舱门后启动主轴');return;}
    // 面板手动启动使用上次 S，首次使用教学设定 800 r/min。程序中的 S0 保持零速。
    if (!state.spindleOn && isFiveAxisSystem(state.system) && !(state.commandRpm > 0 || state.modal.rpm > 0)) {
      state.commandRpm = state.modal.rpm = 800;
    }
    state.spindleOn = !state.spindleOn;
    state.modal.spindle = state.spindleOn ? state.spindleDirection : 0;
    state.auxOverride.spindle = state.modal.spindle;
    scene.setSpindleSpeed((state.commandRpm || state.modal.rpm) * state.spindleOverride / 100);
    scene.setSpindleRunning(state.spindleOn);
    renderCNCscreen();
  });
  $('#cnc-spindle-direction')?.addEventListener('click', () => {
    if (state.spindleOn) { toast('先停止主轴再切换旋向'); return; }
    state.spindleDirection *= -1;
    scene.setSpindleDirection(state.spindleDirection);
    renderCNCscreen();
  });
  $('#cnc-coolant')?.addEventListener('click', () => {
    if (!state.machinePower || state.emergencyStop) { toast('机床电源未就绪'); return; }
    state.coolantOn = !state.coolantOn;
    state.modal.coolant = state.coolantOn;
    state.auxOverride.coolant = state.coolantOn;
    scene.setCoolant(state.coolantOn);
    renderCNCscreen();
  });
  $('#cnc-worklight')?.addEventListener('click', () => {
    state.workLightOn = !state.workLightOn;
    scene.setWorkLight(state.workLightOn);
    renderCNCscreen();
  });
  $('#cnc-single')?.addEventListener('click', () => {
    if (state.running) { toast('程序运行中不能切换单段'); return; }
    state.single = !state.single;
    renderCNCscreen();
  });
  $('#cnc-dry-run')?.addEventListener('click', () => {
    if (state.running) { toast('程序运行中不能切换空运行'); return; }
    state.dryRun = !state.dryRun;
    const activeTool = scene?.mountedTool || state.modal.tool || settings.tool;
    scene.resetMaterialRemoval(state.points, activeTool);
    if (!state.dryRun && !state.machineLock) scene.updateMaterialRemoval(state.points, state.progress, activeTool);
    renderCode();
    renderCNCscreen();
  });
  $('#cnc-machine-lock')?.addEventListener('click', () => {
    if (state.running) { toast('程序运行中不能切换机床锁定'); return; }
    if (!state.machineLock) { state.lockedPosition = currentPosition(); state.lockedRotary = currentRotaryPosition(); }
    else { state.manualPosition = [...state.lockedPosition]; state.manualRotary = { ...state.lockedRotary }; state.manual = true; state.lockedPosition = null; state.lockedRotary = null; invalidateExecution(); }
    state.machineLock = !state.machineLock;
    updateCoordinates();
    renderCode();
    renderCNCscreen();
    toast(state.machineLock ? '机床锁定：程序演示继续，轴位置保持' : '机床锁定已解除');
  });
  $('#cnc-block-skip')?.addEventListener('click', () => setBlockSkip(!state.blockSkip));
  $('#door-toggle')?.addEventListener('click', () => {
    scene.setDoorOpen(!scene.doorOpen);
    if(scene.doorOpen){
      setRunning(false);state.spindleOn=false;scene.setSpindleRunning(false);
      state.modal.spindle=0;state.auxOverride.spindle=0;toast('舱门打开：循环保持，主轴停止；手动点动可继续对刀');
    }
    const doorLabel = $('#door-toggle span');
    if (doorLabel) doorLabel.textContent = scene.doorOpen ? '关闭舱门' : '舱门开关';
    renderCNCscreen();
  });
  $('#cnc-home')?.addEventListener('click', () => {
    executeReferenceReturn();
  });
  $('#cnc-stop, #cnc-cycle-pause')?.addEventListener('click', () => setRunning(false));
  $('#cnc-cycle-start')?.addEventListener('click', cycleStart);
  $('#cnc-optional-stop')?.addEventListener('click', () => { state.optionalStop = !state.optionalStop; renderCNCscreen(); });
  $('#cnc-cycle-reset')?.addEventListener('click', reset);
  $('#cnc-estop')?.addEventListener('click', () => {
    stopJog();
    state.emergencyStop = !state.emergencyStop;
    if (state.emergencyStop) {
      state.alarm = 'EMG：急停回路断开';
      state.resetRequired = true;
      state.referenced.fill(false);
      state.servoReady = false;
      state.spindleOn = false;
      state.coolantOn = false;
      state.modal.spindle = 0; state.modal.coolant = false; state.auxOverride = {};
      scene.setSpindleRunning(false);
      scene.setCoolant(false);
      setRunning(false);
    } else {
      state.alarm = `急停已释放；${state.machinePower ? '' : '先单独接通电源，'}按 RESET 清除报警，再使能伺服`;
    }
    renderCNCscreen();
  });
  $('#feed-override')?.addEventListener('input', () => {
    state.speed = Number($('#feed-override').value);
    $('#speed').value = String(state.speed);
    $('#speed-value').textContent = state.speed;
    $('#speed').style.setProperty('--fill', `${state.speed / 200 * 100}%`);
    $('#feed-override') && ($('#feed-override').value = String(state.speed));
    refreshOperate();
  });
  $('#spindle-override')?.addEventListener('input', () => {
    state.spindleOverride = Number($('#spindle-override').value);
    scene.setSpindleSpeed((state.commandRpm || state.modal.rpm) * state.spindleOverride / 100);
    refreshOperate();
  });
  $('#rapid-override')?.addEventListener('input', () => {
    state.rapidOverride = Number($('#rapid-override').value);
    refreshOperate();
  });
}

function jog(axis, distance) {
    const previous = currentPosition(), next = [...previous], startRotary = currentRotaryPosition(), rotary = { ...startRotary };
    const index = 'XYZAC'.indexOf(axis);
    if (index < 0) return false;
    if (index < 3) next[index] += distance;
    else {
      const limits = fiveAxisMachineConfiguration().kinematics.rotaryLimits[axis];
      const value = rotary[axis] + distance;
      if (value < limits.min || value > limits.max) { toast(`${axis} 超出显示范围`); return false; }
      rotary[axis] = value;
    }
    if (!modelMotionReady([{ p: previous, rotary: startRotary }, { p: next, rotary }])) return false;
    state.manualPosition = next; state.manualRotary = rotary;
    state.manual = true; state.progress = 0;
    invalidateExecution(); updateCoordinates(); renderCNCscreen(); return true;
}

function showController() {
  if (isFiveAxisSystem(state.system) && (!state.loaded || state.modelLoading)) {
    const next = operateMotionReason(state, scene, false);
    toast(state.modelError && !state.modelLoading ? `${state.modelError}　${next}` : next);
    return;
  }
  ensureMachineAudio();
  if (isFiveAxisSystem(state.system)) {
    mountOperate({ state, scene, openDrawer, setCncMode, executeReferenceReturn, jog, stopJog, setRunning, cycleStart, runMdiBlock, reset,
      currentMachinePosition: displayedMachinePosition, currentRotaryPosition, currentWorkPosition, activeCompensation, listOperatePrograms, programLines,
      rememberOperateProgram, applyFile, offsetScreen: () => offsetScreen() + (state.offsetPage === 'work' ? machineOriginScreen() : ''),
      bindOffsetInputs, bindMachineControls, bindConsoleAccessories,
      toast, icons, setJogHeld: held => { jogPointerActive = held; updateModelControls(); } });
    return;
  }
  const siemens = isFiveAxisSystem(state.system);
  const axes = axisSet(state.system);
  const screens = siemens ? [['POS','crosshair','机床'],['PROG','file-code-2','程序'],['OFFSET','sliders-horizontal','参数'],['SYSTEM','settings-2','诊断'],['MESSAGE','message-square-text','消息'],['ALARM','triangle-alert','报警']] : [['POS','crosshair'],['PROG','file-code-2'],['OFFSET','sliders-horizontal'],['SYSTEM','settings-2'],['MESSAGE','message-square-text'],['ALARM','triangle-alert'],['MACRO','variable']];
  const modes = siemens ? [['JOG','JOG','move'],['MDI','MDA','terminal'],['AUTO','AUTO','list-video'],['REF','REF POINT','crosshair'],['HANDLE','手轮','circle-dot'],['EDIT','程序编辑','pencil']] : [['EDIT', '编辑', 'pencil'], ['AUTO', '自动', 'list-video'], ['MDI', 'MDI', 'terminal'], ['JOG', '点动', 'move'], ['HANDLE', '手轮', 'circle-dot'], ['REF', '回零', 'crosshair']];
  const steps = [['0.001', '×1'], ['0.01', '×10'], ['0.1', '×100'], ['1', '×1000']];
  const numberKeys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '+', '-', '0', '.'];
  const letterKeys = siemens ? [...'XYZACGMFSTN', '=', '"', ';', '/'] : ['X', 'Y', 'Z', 'G', 'M', 'F', 'S', 'T', 'N', 'H', 'D', 'I', 'J', 'K', 'R', 'P', 'Q', 'L', 'U', 'W', '#', '[', ']', '=', '/', '*'];
  const keySymbols = { '7':'chart-no-axes-column-increasing','8':'network','9':'panel-top','4':'arrow-left','5':'circle','6':'arrow-right','1':'corner-down-left','2':'arrow-down','3':'corner-down-right','+':'plus','-':'minus','0':'circle-dot','.':'dot', X:'move-horizontal',Y:'move-vertical',Z:'move-3d',G:'code-xml',M:'cpu',F:'gauge',S:'rotate-3d',T:'drill',N:'list-ordered',H:'ruler',D:'ruler' };
  const dataKey = key => `<button class="cnc-data-key ${/[A-Z]/.test(key) ? 'cnc-letter-key' : ''}" data-key="${key}" aria-label="输入 ${key}" title="输入 ${key}"><i data-lucide="${keySymbols[key] || 'code-xml'}"></i><span>${key}</span></button>`;
  const commandKey = (action, icon, label, description = label) => `<button class="cnc-data-key cnc-command-key" data-action="${action}" aria-label="${description}" title="${description}"><i data-lucide="${icon}"></i><span>${label}</span></button>`;
  openDrawer(`${controllerLabel(state.system)} 示教操作台`, `<div class="cnc-console ${siemens ? 'sinumerik-console' : ''}">
    <div class="cnc-console-head"><span class="cnc-model-name"><span class="cnc-brand-name">${siemens ? 'SIEMENS' : 'BO'}</span> ${siemens ? 'SINUMERIK Operate' : '数控操作面板'} <small>${controllerLabel(state.system)}</small></span><div class="cnc-console-electrical"><button id="cnc-power" aria-pressed="${state.machinePower}" title="接通或关闭机床电源"><i data-lucide="power"></i><span>机床电源</span></button><button id="cnc-servo" aria-pressed="${state.servoReady}" title="伺服使能"><i data-lucide="activity"></i><span>伺服 READY</span></button></div><span class="cnc-console-status" id="cnc-console-status"><i></i></span><span class="cnc-mode-lamp">MODE <strong id="cnc-mode-indicator"></strong></span></div>
    <div class="cnc-top-unit">
      <section class="cnc-display-unit" aria-label="CNC 显示器">
        <div class="cnc-screen-tabs">${screens.map(([screen, icon, caption = screen]) => `<button class="cnc-screen-tab ${state.cncScreen === screen ? 'selected' : ''}" data-screen="${screen}" aria-label="${caption} 页面"><i data-lucide="${icon}"></i>${caption}</button>`).join('')}</div>
    <div class="cnc-screen-frame"><div class="cnc-screen-brand"><span>${siemens ? '通道 1 · DMU 75' : controllerLabel(state.system)}</span><span id="cnc-message" role="status"></span></div><div class="cnc-screen" id="cnc-screen-content"></div><div class="cnc-mdiline"><label for="mdi-input">MDI</label><textarea id="mdi-input" rows="2" aria-label="MDI 程序块输入" autocomplete="off" spellcheck="false"></textarea><button id="mdi-clear" title="清除输入" aria-label="清除输入"><i data-lucide="delete"></i></button><div class="cnc-coordinate-commands"><button id="cnc-set-zero" title="以当前位置设置G54工件零点" aria-label="设置G54工件零点"><i data-lucide="locate-fixed"></i><span>设工件零点</span></button><button id="cnc-zero-relative" title="将当前位置设为相对坐标零点" aria-label="清零相对坐标"><i data-lucide="target"></i><span>相对清零</span></button></div></div></div>
        <div class="cnc-softkeys">${screens.map(([screen, icon, caption = screen], index) => `<button data-screen="${screen}" aria-label="F${index + 1} ${caption}"><small>F${index + 1}</small><i data-lucide="${icon}"></i><span>${caption}</span></button>`).join('')}</div>
      </section>
      <section class="cnc-keyboard-unit" aria-label="CNC 数据键盘">
        <div class="cnc-keyboard-title">数据输入面板<span>${siemens ? 'MPF · MDA' : 'EDIT · MDI · 程序搜索'}</span></div>
        <div class="cnc-keyboard-grid">${numberKeys.map(dataKey).join('')}${letterKeys.filter(key => isMillSystem(state.system) || key !== 'Y').map(dataKey).join('')}${commandKey('eob','corner-down-left',siemens ? '换行' : 'EOB','程序块换行')}${commandKey('insert','list-plus',siemens ? '插入' : 'INSERT','选择程序插入方式')}${commandKey('alter','replace',siemens ? '替换' : 'ALTER','选择程序替换方式')}${commandKey('delete','delete',siemens ? 'DEL' : 'DELETE','删除输入或程序段')}${commandKey('clear','eraser',siemens ? '清除' : 'CAN','清除输入缓冲')}${commandKey('input','corner-down-left',siemens ? '输入' : 'INPUT','输入或提交当前程序段')}</div>
      </section>
    </div>
    <div class="cnc-operator-unit">
      <section class="cnc-control-section">
        <div class="cnc-section-label"><i data-lucide="sliders-horizontal"></i>运行方式</div><div class="cnc-mode-selector">${modes.map(([mode, label, icon]) => `<button class="cnc-mode-key ${state.controlMode === mode ? 'selected' : ''}" data-mode="${mode}" aria-label="${label}模式" title="${label}模式"><i data-lucide="${icon}"></i><span>${label}</span></button>`).join('')}</div>
        <div class="cnc-section-label cnc-jog-label"><i data-lucide="move-3d"></i>手动轴移动 <span>JOG</span></div><div class="cnc-step-selector">${steps.map(([step, label]) => `<button class="cnc-step-key ${Number(step) === state.jogStep ? 'selected' : ''}" data-jog-step="${step}" title="${step} ${siemens ? 'mm / °' : '毫米'}增量" aria-label="点动增量 ${step} ${siemens ? 'mm / °' : '毫米'}"><i data-lucide="${step === '0.001' ? 'move-down-right' : step === '0.01' ? 'move-diagonal-2' : step === '0.1' ? 'move-3d' : 'fast-forward'}"></i><span>${label}</span></button>`).join('')}</div>
        <div id="cnc-reference-status" class="cnc-reference-status"></div><div class="cnc-axis-pad">${axes.map(axis => `<div class="jog-axis"><span>${axis}<small>轴</small></span><button data-jog="${axis}" data-direction="-1" aria-label="${axis}负向点动" title="${axis}负向"><i data-lucide="${axis === 'X' ? 'arrow-left' : axis === 'Y' ? 'arrow-down' : 'arrow-down-left'}"></i></button><button data-jog="${axis}" data-direction="1" aria-label="${axis}正向点动" title="${axis}正向"><i data-lucide="${axis === 'X' ? 'arrow-right' : axis === 'Y' ? 'arrow-up' : 'arrow-up-right'}"></i></button></div>`).join('')}</div>
      </section>
      <section class="cnc-control-section cnc-motion-section">
        <div class="cnc-section-label"><i data-lucide="workflow"></i>运行与辅助功能</div><div class="cnc-cycle-controls"><button class="cnc-cycle-start" id="cnc-cycle-start"><i data-lucide="play"></i><span>循环启动</span></button><button id="cnc-stop" class="cnc-stop-key"><i data-lucide="pause"></i><span>进给保持</span></button><button id="cnc-cycle-reset" class="cnc-reset-key"><i data-lucide="rotate-ccw"></i><span>复位</span></button><button id="cnc-estop" class="cnc-estop-key" aria-pressed="${state.emergencyStop}" aria-label="${state.emergencyStop ? '释放急停' : '急停'}" title="${state.emergencyStop ? '释放急停' : '急停'}"><i data-lucide="octagon-alert"></i><b>${state.emergencyStop ? '释放急停' : '急停'}</b></button></div>
        <div class="cnc-function-controls"><button id="cnc-optional-stop" aria-pressed="${state.optionalStop}" title="M01 选择停止"><i data-lucide="pause-circle"></i><span>选择停止</span></button><button id="cnc-single" aria-pressed="${state.single}" title="单段运行"><i data-lucide="step-forward"></i><span>单段</span></button><button id="cnc-dry-run" aria-pressed="${state.dryRun}" title="空运行，跳过材料去除"><i data-lucide="wind"></i><span>空运行</span></button><button id="cnc-machine-lock" aria-pressed="${state.machineLock}" title="锁定轴位置，仅回放程序"><i data-lucide="lock-keyhole"></i><span>机床锁定</span></button><button id="cnc-block-skip" aria-pressed="${state.blockSkip}" title="跳过斜线程序段"><i data-lucide="list-filter"></i><span>跳段</span></button></div>
        <div class="cnc-aux-controls"><button id="cnc-spindle" aria-pressed="${state.spindleOn}" title="主轴启动或停止"><i data-lucide="fan"></i><span>主轴启动</span></button><button id="cnc-spindle-direction" aria-pressed="${state.spindleDirection < 0}" title="切换主轴正转/反转"><i data-lucide="rotate-cw"></i><span>正反转</span></button><button id="cnc-coolant" aria-pressed="${state.coolantOn}" title="冷却液开关"><i data-lucide="waves"></i><span>冷却液关</span></button><button id="cnc-worklight" aria-pressed="${state.workLightOn}" title="工作灯开关"><i data-lucide="lightbulb"></i><span>工作灯关</span></button><button id="door-toggle" aria-pressed="${scene.doorOpen}" title="打开或关闭机床舱门"><i data-lucide="door-open"></i><span>${scene.doorOpen ? '关闭舱门' : '舱门开关'}</span></button><button id="cnc-home" ${state.controlMode !== 'REF' ? 'disabled' : ''} title="按参考点模式返回机床参考位置"><i data-lucide="house"></i><span>参考点返回</span></button></div>
      </section>
      <section class="cnc-control-section cnc-override-section">
        <div class="cnc-section-label"><i data-lucide="gauge"></i>倍率调整</div><label class="cnc-override"><span><b>进给倍率</b><strong id="feed-override-value">${state.speed}%</strong></span><input id="feed-override" type="range" min="0" max="200" step="5" value="${state.speed}" aria-label="进给倍率"></label><label class="cnc-override"><span><b>快速倍率</b><strong id="rapid-override-value">${state.rapidOverride}%</strong></span><input id="rapid-override" type="range" min="0" max="100" step="25" value="${state.rapidOverride}" aria-label="快速移动倍率"></label><label class="cnc-override"><span><b>主轴倍率</b><strong id="spindle-override-value">${Math.round(800 * state.spindleOverride / 100)} rpm</strong></span><input id="spindle-override" type="range" min="50" max="150" step="10" value="${state.spindleOverride}" aria-label="主轴倍率"></label><div class="cnc-override-marks"><span>0</span><span>100</span><span>200</span></div>
      </section>
    </div>
    <p class="cnc-local-note">${siemens ? 'SINUMERIK 840D sl · DMU 75 monoBLOCK' : '面板按0i示教操作定义驱动三维仿真，状态、倍率和轴位置同步显示。'}</p>
  </div>`, 'cnc');
  renderCNCscreen();
  $$('[data-screen]').forEach(button => button.onclick = () => { state.cncScreen = button.dataset.screen; renderCNCscreen(); });
  bindConsoleAccessories();
  $$('[data-position-page]').forEach(button => button.onclick = () => { state.positionPage = button.dataset.positionPage; renderCNCscreen(); });
  $$('.cnc-mode-key').forEach(button => button.onclick = () => setCncMode(button.dataset.mode));
  $$('.cnc-step-key').forEach(button => button.onclick = () => {
    state.jogStep = Number(button.dataset.jogStep);
    $$('.cnc-step-key').forEach(item => item.classList.toggle('selected', item === button));
    toast(`手动增量设为 ${state.jogStep} ${siemens ? 'mm / °' : 'mm'}`);
  });
  // 点动与五轴面板共用同一轴位置更新。
  $$('[data-jog]').forEach(button => button.onclick = () => {
    if (state.modelLoading || !state.loaded) { toast('机床模型正在载入，请稍候再启动运动。'); return; }
    if (!state.machinePower || !state.servoReady || state.emergencyStop) { toast('机床电源或伺服未就绪'); return; }
    const axis = button.dataset.jog;
    const index = 'XYZAC'.indexOf(axis);
    if (state.controlMode === 'REF') { executeReferenceReturn(index); return; }
    if (!['JOG', 'HANDLE'].includes(state.controlMode)) { toast('先选择 JOG 或手轮模式'); return; }
    jog(axis, Number(button.dataset.direction) * state.jogStep);
  });
  // JOG 长按持续移动；HANDLE 每次脉冲按所选增量移动，REF 只触发回参考点。
  $$('[data-jog]').forEach(button => {
    const release=()=>{stopJog();updateModelControls();};
    button.onpointerdown=event=>{
      if(button.disabled||state.modelLoading||!state.loaded)return;
      jogPointerActive=true;
      button.setPointerCapture(event.pointerId);
      updateModelControls();
      if(state.controlMode!=='JOG')return;
      jogDelay=setTimeout(()=>{
        jogDelay=null;
        let stamp=performance.now();
        jogTimer=setInterval(()=>{
          if(!state.machinePower||!state.servoReady||state.emergencyStop||state.running||state.modelLoading){release();return;}
          const now=performance.now(),dt=Math.min(.2,(now-stamp)/1000);stamp=now;
          if (!jog(button.dataset.jog, Number(button.dataset.direction) * (300 * state.speed / 100) / 60 * dt)) release();
        },40);
      },250);
    };
    button.onpointerup=release;button.onpointercancel=release;button.onlostpointercapture=release;
  });
  bindMachineControls();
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
    for (const axis of ['a', 'c']) $(`#axis-${axis}`).textContent = '—';
    $('#progress-label').innerHTML = '0.0 <small>%</small>';
    $('#timeline').value = 0;
    $('#timeline').style.setProperty('--fill', '0%');
    $('#elapsed').textContent = '00:00';
    scene.tool.visible = false;
    return;
  }
  const toolChange = scene.toolChange;
  scene.tool.visible = !toolChange?.active || !toolChange.swapped || toolChange.progress >= .82;
  const requestedIndex = Math.min(state.points.length - 1, Math.floor(state.progress * Math.max(0, state.points.length - 1)) + 1);
  const activeToolIndex = state.manual ? (state.modal.tool || settings.tool) : (state.points[requestedIndex]?.tool || state.modal.tool || settings.tool);
  const committedProgress = scene?.voxelMode && state.resumeProgress !== null
    ? Math.max(state.progress, scene.inspectMaterialRemoval().cutProgress) : state.progress;
  const material = !state.manual && !state.dryRun && !state.machineLock
    ? scene?.updateMaterialRemoval(state.points, committedProgress, activeToolIndex, {
      realtime: true, catchUp: !state.running && !state.executionPrepared,
    })
    : null;
  // 逐帧生成切口时，动画刀尖和坐标读数只前进到已经提交的实体表面。
  const visibleProgress = material?.voxelMode ? material.displayedProgress : state.progress;
  state.displayedVoxelProgress = material?.voxelMode ? visibleProgress : null;
  const cursor = visibleProgress * Math.max(0, state.points.length - 1);
  const pointIndex = Math.min(state.points.length - 1, Math.ceil(cursor - 1e-8));
  const displayPoint = state.points[pointIndex];
  if (material?.voxelMode && !state.executionPrepared && displayPoint?.tool && !scene.isToolChanging()) {
    const visualKey = toolVisualKey(displayPoint);
    if (visualKey !== state.visualToolKey) {
      scene.makeTool(displayPoint.tool, displayPoint.toolGeometry || state.controllerData.tools[displayPoint.tool]);
      state.visualToolKey = visualKey;
    }
  }
  const p = currentPosition(visibleProgress);
  const rotary = isFiveAxisSystem(state.system) ? currentRotaryPosition(visibleProgress) : null;
  const previous = scene?.currentPoint;
  const moving = previous && (p.some((value, i) => Math.abs(value - previous[i]) > 1e-7) ||
    rotary && (rotary.A !== scene.currentRotary?.A || rotary.C !== scene.currentRotary?.C));
  if (moving && !state.machineLock) lastMotionTime = performance.now();
  for (const [i, axis] of [...'xyz'].entries()) {
    const value = state.coordinate === 'remaining' ? (state.points.at(-1)?.p[i] ?? p[i]) - p[i] : p[i];
    $(`#axis-${axis}`).textContent = `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(3).padStart(7, '0')}`;
  }
  if (isFiveAxisSystem(state.system)) {
    for (const axis of ['A', 'C']) $(`#axis-${axis.toLowerCase()}`).textContent = `${(Number(rotary[axis]) || 0) < 0 ? '−' : '+'}${Math.abs(Number(rotary[axis]) || 0).toFixed(3).padStart(7, '0')}°`;
  }
  if (!state.machineLock) scene?.setPosition(p, rotary);
  if (scene && state.displayedTool !== scene.mountedTool) updateConfiguration();
  if (state.manual && state.spindleOn && !state.dryRun && !state.machineLock) {
    const radius = scene?.tool.userData.profile?.radius || state.controllerData.tools[activeToolIndex]?.radius || 5;
    scene?.updateManualCut(previous, p, activeToolIndex, radius);
  }
  const segment = state.points[pointIndex];
  if (moving && scene?.cuttingActivity) lastCutTime = performance.now();
  scene?.setCuttingActive(!!(moving && state.spindleOn && !state.dryRun && !state.machineLock && (state.manual || (state.running && segment && !segment.rapid && segment.spindle !== 0)) && performance.now() - lastCutTime < 110));
  if (scene?.cuttingActive && scene.cuttingActivity) scene.spawnChips();
  syncMachineAudio();
  $('#progress-label').innerHTML = `${(state.progress * 100).toFixed(1)} <small>%</small>`;
  $('#timeline').value = Math.round(state.progress * 1000);
  $('#timeline').style.setProperty('--fill', `${state.progress * 100}%`);
  const seconds = Math.floor(state.elapsed);
  $('#elapsed').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  refreshOperate();
}

function setRunning(running) {
  const wasRunning = state.running;
  if (running && state.collisionStop) { toast('碰撞报警尚未复位，请先按 RESET 并检查当前刀路。'); return; }
  if (!running) cancelStartPreparation();
  if (running && (!state.loaded || state.modelLoading)) { toast('机床模型正在载入，请稍候再启动运动。'); return; }
  if (running && !state.referenceReturn && scene?.voxelMode && !scene.voxelBaselineReady) { toast('毛坯三维表面仍在构建，请稍候再启动加工。'); return; }
  if (running && (state.emergencyStop || !state.machinePower || !state.servoReady || state.resetRequired)) { toast('机床电源、复位、伺服或急停状态不允许运行'); return; }
  let alignedToMaterial = false;
  if (!running && wasRunning && scene?.voxelMode) {
    if (state.executionPrepared && !state.manual && !state.referenceReturn && !state.dryRun && !state.machineLock) {
      const executionProgress = state.progress;
      const removal = scene.flushMaterialDisplay();
      if (executionProgress > removal.displayedProgress + 1e-9) {
        state.resumeProgress = Math.max(state.resumeProgress ?? 0, executionProgress);
        state.progress = removal.displayedProgress;
        alignedToMaterial = true;
      }
      state.displayedVoxelProgress = removal.displayedProgress;
    }
    scene.cancelVoxelGpuBatch();
  }
  if (running && state.resumeProgress !== null) {
    state.progress = state.resumeProgress;
    state.resumeProgress = null;
  }
  state.running = running;
  scene?.setToolChangePaused(!running);
  if (!running) scene?.setCuttingActive(false);
  if (!running) { lastCutTime = -Infinity; lastMotionTime = -Infinity; }
  syncMachineAudio();
  $('.studio').classList.toggle('running', running);
  const complete = state.progress >= 1;
  $('#run-state-text').textContent = running ? (state.single ? '单段回放' : '正在回放') : state.issue ? '程序含未支持指令' : complete ? '回放完成' : state.progress > 0 ? '已暂停' : '准备就绪';
  $('#play').innerHTML = `<i data-lucide="${running ? 'pause' : 'play'}"></i><span>${running ? '暂停回放' : complete ? '重新回放' : '开始回放'}</span>`;
  $('#play').disabled = !state.loaded || !!state.issue || !state.points.length;
  icons();
  if (!running && wasRunning && scene?.voxelMode) {
    if (alignedToMaterial) updateCoordinates();
    renderCode();
  }
  else if ($('#cnc-screen-content')) renderCNCscreen();
  updateModelControls();
}

function reset() {
  const visibleProgress = state.displayedVoxelProgress ?? state.progress;
  state.manualRotary = currentRotaryPosition(visibleProgress);
  const cancelledPoint = scene?.cancelToolChange();
  scene?.cancelVoxelGpuBatch({ retire: true });
  state.visualToolKey = null;
  stopJog();
  const position = cancelledPoint || currentPosition(visibleProgress);
  if (state.mdiReturn) {
    state.points = state.mdiReturn.points;
    state.blocks = state.mdiReturn.blocks || [];
    state.mdiReturn = null;
    scene.setPath(state.points, { preserveMaterial: isFiveAxisSystem(state.system) });
  }
  state.progress = 0;
  state.elapsed = 0;
  state.manual = true;
  state.manualPosition = position;
  state.spindleOn = false;
  state.auxOverride = {};
  state.referenceReturn = false;
  state.coolantOn = false;
  state.controllerMessage = '';
  state.collisionStop = false;
  state.collisionReport = null;
  state.alarm = state.emergencyStop ? '急停仍处于按下状态' : '';
  state.operateRecovery = null;
  state.resetRequired = state.emergencyStop;
  // 复位可能打断换刀，逻辑刀号必须回到仍实际挂在主轴上的刀具。
  const mountedTool = Number(scene?.mountedTool) || Number(state.modal.tool) || 1;
  state.modal = { ...(isFiveAxisSystem(state.system) ? { ...defaultSinumerikModal(), workOffset: state.modal.workSystem } : defaultModal(state.system)), tool: mountedTool, offset: state.modal.offset, workSystem: state.modal.workSystem };
  invalidateExecution();
  scene?.setSpindleRunning(false);
  scene?.setCoolant(false);
  if (!isFiveAxisSystem(state.system)) scene?.resetMaterialRemoval(state.points, mountedTool);
  setRunning(false);
  updateCoordinates();
  renderCode();
}

async function loadSystem(system, preparedCustomStock = null) {
  cancelStartPreparation();
  const generation = ++systemGeneration;
  ++modelSelectionGeneration;
  stopJog();
  state.modelLoading = false;
  state.modelRequestedId = null;
  state.modelProgress = null;
  state.modelError = '';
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
  state.manualPosition = isMillSystem(system) ? [0, 0, 50] : [100, 0, 100];
  state.manualRotary = { A: 0, B: 0, C: 0 };
  state.lockedRotary = null;
  state.positionPage = 'absolute'; state.cncScreen = 'POS';
  const dataSystem = isMillSystem(system) ? 'mill' : system;
  state.controllerProfile = isFiveAxisSystem(system) ? 'sinumerik-840dsl' : system === 'turn' ? 'fanuc-0it' : 'fanuc-0im';
  state.controllerData = { ...defaultControllerData(dataSystem), ...controllerStore[system] };
  state.modal = isFiveAxisSystem(system) ? defaultSinumerikModal() : defaultModal(dataSystem);
  const setupTool = state.controllerData.setupTool ?? (system === 'mill' ? settings.tool : 1);
  if (Number.isInteger(setupTool) && setupTool >= 1 && setupTool <= 32) state.modal.tool = setupTool;
  if (system === 'turn') state.modal.offset = state.modal.tool;
  state.commandRpm = state.modal.rpm;
  state.referenced = isFiveAxisSystem(system) ? [false, false, false, false, false] : [false, false, false];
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
  state.mdiSource = '';
  state.searchBuffer = '';
  state.searchLine = null;
  state.emergencyStop = false;
  state.alarm = '';
  state.controllerMessage = '';
  scene?.setSpindleRunning(false);
  scene?.setSpindleDirection(1);
  scene?.setCoolant(false);
  scene?.setWorkLight(false);
  setRunning(false);
  const turning = system === 'turn', fiveAxis = isFiveAxisSystem(system);
  $('#system-number').textContent = fiveAxis ? '840' : turning ? '004' : '003';
  $('#watermark-controller').textContent = fiveAxis ? 'SINUMERIK' : 'FANUC';
  $('#cnc-live-readout small').textContent = fiveAxis ? 'MCS · mm / °' : '机械 mm';
  $('#watermark-model').textContent = fiveAxis ? '840D sl' : turning ? '0iT' : '0iM';
  $('#machine-title').textContent = fiveAxis ? 'DMG MORI DMU 75 monoBLOCK' : turning ? '两轴数控车削工作台' : '三轴立式加工中心';
  $('#machine-subtitle').innerHTML = `${controllerLabel(system)} <span>·</span> ${fiveAxis ? 'A / C 轴运动预览' : turning ? '两轴车削' : '三轴加工'}`;
  $('#axis-count').textContent = fiveAxis ? 'X / Y / Z / A / C' : turning ? 'X / Z' : 'X / Y / Z';
  $('#row-y').hidden = turning;
  $('#row-y').style.display = turning ? 'none' : '';
  $('#row-a').hidden = !fiveAxis;
  $('#row-c').hidden = !fiveAxis;
  $('#table-note').textContent = fiveAxis ? 'A / C 摆动回转工作台' : turning ? '车削工作区' : '三轴铣削';
  // 三轴标牌是固定屏幕坐标，不能指向可旋转查看的 DMU 总装部件。
  $$('.machine-label').forEach(label => label.hidden = fiveAxis);
  $('#dmu-spindle-view').hidden = !fiveAxis;
  $('#scene-caption').textContent = fiveAxis ? '03 / DMU 75 monoBLOCK' : turning ? '02 / 数控车削工作台' : '01 / 立式加工中心';
  $('#project-name').textContent = fiveAxis ? '五轴联动 · DMU 75' : turning ? '数控车削 · 轮廓预览' : '三轴铣削 · 轮廓加工';
  $('#header-status').textContent = '独立工作台';
  $('#loading-indicator').style.display = 'flex';
  $('#loading-indicator').textContent = '正在载入机床…';
  updateConfiguration();
  try {
    const content = async () => {
      if (programs[system]) return programs[system];
      if (fiveAxis) {
        const saved = listOperatePrograms().find(item => item.name === (state.controllerData.operateSelected || 'DMU75_DEMO.MPF'));
        if (saved) return saved;
        const text = await fetch('./DMU75_DEMO.MPF').then(x => { if (!x.ok) throw new Error('DMU75_DEMO.MPF读取失败'); return x.text(); });
        return { text: text.replace(/^\uFEFF/, ''), name: 'DMU75_DEMO.MPF' };
      }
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
    if (fiveAxis) scene.machine.visible = false;
    state.modelId = scene.modelId || originalModelId(system);
    Object.assign(state, {text:program.text,name:program.name,points:program.points || [],issue:program.issue});
    if (fiveAxis && !listOperatePrograms().some(item => item.name === state.name)) rememberOperateProgram(state.name, state.text);
    scene.makeTool(state.modal.tool, state.controllerData.tools[state.modal.tool]);
    const interpreted = fiveAxis && state.text.length > persistentProgramLimit
      ? addSinumerikState(await interpretSinumerikAsync(state.text, sinumerikOptions({})))
      : compile();
    if (generation !== systemGeneration) return;
    state.points = interpreted.points;
    state.issue = interpreted.issue;
    state.sourcePoints = [...state.points];
    state.points = state.blockSkip ? state.sourcePoints.filter(point => !point.skip) : [...state.sourcePoints];
    if (fiveAxis && settings.stockShape === impellerShape) await loadImpellerStockMesh();
    if (generation !== systemGeneration) return;
    scene.makeStock(turning ? settings.turnStock : settings.stock, state.points, stockOptions(), preparedCustomStock);
    scene.setPath(state.points);
    scene.machine.visible = !fiveAxis && $('#toggle-machine').getAttribute('aria-pressed') === 'true';
    scene.stock.visible = $('#toggle-stock').getAttribute('aria-pressed') === 'true';
    scene.wireframe($('#toggle-wire').getAttribute('aria-pressed') === 'true');
    $('#asset-count').textContent = fiveAxis ? 'DMU 75 · 主轴 / 摆台 / 转盘' : turning ? '独立重构 · 卡盘 / 刀塔' : '独立重构 · 立柱 / 主轴 / 工作台';
    $('#project-subtitle').textContent = `本地工作区 · ${state.name.replace(/\.[^.]+$/, '')}`;
    renderCode();
    updateConfiguration();
    updateCoordinates();
    setRunning(false);
    await restoreMachineModel(generation);
    if (generation !== systemGeneration) return;
    if (fiveAxis) {
      if (scene.modelId !== originalModelId(system) || !scene.modelAdapter) throw new Error('DMU 75 总装未就绪');
      scene.machine.visible = $('#toggle-machine').getAttribute('aria-pressed') === 'true';
    }
    state.loaded = true;
    $('#loading-indicator').style.display = 'none';
    setRunning(false);
    updateModelControls();
    if ($('#drawer').open && $('#drawer').classList.contains('cnc-drawer')) showController();
    window.dispatchEvent(new CustomEvent('machine-ready', { detail: system }));
  } catch (error) {
    if (generation !== systemGeneration) return;
    state.loaded = false;
    if (fiveAxis) { scene.machine.visible = false; scene.tool.visible = false; scene.stock.visible = false; scene.path.visible = false; state.modelError = error.message; }
    if ($('#drawer').open && $('#drawer').classList.contains('cnc-drawer')) closeDrawer();
    setRunning(false); updateModelControls();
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
  openDrawer('程序编辑', `<p class="drawer-intro">${isFiveAxisSystem(state.system) ? 'SINUMERIK 840D sl · 主程序（MPF）' : '编辑 NC 程序并保存。支持圆弧、宏程序、子程序、刀补与工件坐标。应用后由 AUTO/MDI 循环启动执行。'}</p><label class="sr-only" for="program-editor">NC程序内容</label><textarea class="editor" id="program-editor" spellcheck="false"></textarea><div class="editor-status"><span>${escapeHtml(state.name)}</span><span id="editor-lines"></span></div><div id="editor-issue" class="error-text"></div><button class="primary-button" id="apply-program"><i data-lucide="check"></i>应用到预览</button><button class="secondary-button" id="export-editor"><i data-lucide="download"></i>导出 NC 文件</button>`, 'program');
  const editor = $('#program-editor');
  editor.value = state.text;
  const count = () => $('#editor-lines').textContent = `${editor.value.split(/\r?\n/).length} 行`;
  count();
  editor.addEventListener('input', count);
  $('#apply-program').onclick = () => {
    if (isFiveAxisSystem(state.system)) {
      if (applyFile(state.name, editor.value, { keepPanel: true })) {
        $('#editor-issue').textContent = state.issue || '';
        if (!state.issue) closeDrawer();
      }
      return;
    }
    const position = currentPosition();
    state.manualRotary = currentRotaryPosition();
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
  openDrawer('项目工作区', `<p class="drawer-intro">在已标记的数控系统间切换，并管理本地 NC 程序与机床配置。</p><button class="project-item" id="sample-mill"><i data-lucide="box"></i><div><b>三轴铣削 · EX10</b><small>FANUC 0iM / 原始轨迹</small></div><i data-lucide="arrow-up-right"></i></button><button class="project-item" id="sample-mill-cut"><i data-lucide="box"></i><div><b>三轴铣削 · 去料演示</b><small>FANUC 0iM / 多层切削</small></div><i data-lucide="arrow-up-right"></i></button><button class="project-item" id="sample-turn"><i data-lucide="disc-3"></i><div><b>数控车削 · 轮廓预览</b><small>FANUC 0iT / 两轴车削</small></div><i data-lucide="arrow-up-right"></i></button><button class="primary-button" id="project-import"><i data-lucide="folder-open"></i>打开 NC 程序或工作区</button><button class="secondary-button" id="project-export"><i data-lucide="download"></i>导出工作区配置</button><p class="section-label">当前工作区</p><div class="info-list"><div><span>系统</span><b>${controllerLabel(state.system)}</b></div><div><span>程序</span><b>${escapeHtml(state.name)}</b></div><div><span>单位</span><b>毫米 mm</b></div><div><span>模型</span><b data-machine-model-name>${escapeHtml(getMachineModel(scene.modelId)?.name || '原有模型')}</b></div></div>`, 'project');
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
        const source=await decodeNcFile(file), number=source.match(/^\s*O\s*(\d+)/im)?.[1] || file.name.match(/^O(\d+)/i)?.[1];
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
  if (isFiveAxisSystem(state.system)) { libraryButton.remove(); libraryList.remove(); }
  icons();
  $('#project-export').onclick = () => saveText(JSON.stringify(exportWorkspace(), null, 2), 'workspace.bo-cnc.json');
}

function toolDisplayName(number, tool) {
  if (tool.name) return tool.name;
  if (state.system === 'turn') return '外圆车刀';
  const shape = tool.shape || (number === 2 ? 'ball' : 'flat');
  if (shape === 'ball') return '球头立铣刀';
  if (shape === 'bull') return '圆角立铣刀';
  if (shape === 'taper-ball') return '锥球铣刀';
  return number === 3 && !tool.shape ? '圆角立铣刀' : '平底立铣刀';
}

function toolEditReason() {
  if (!state.loaded || state.modelLoading) return '请等待机床模型载入。';
  if (modelMotionBusy()) return '请先完成当前运动，或按复位结束循环，再编辑或装刀。';
  return state.spindleOn ? '请先停止主轴，再编辑或装刀。' : '';
}

// 写入控制器刀表。改变在位刀伸出量时以当前机械位置为基准，保留工件和台面姿态。
function writeTool(number, changes, mount = false, edge = 1) {
  const reason = toolEditReason();
  if (reason) { toast(reason); return false; }
  const current = state.controllerData.tools[number] || {};
  const edgeNumber = Number.isInteger(Number(edge)) && Number(edge) >= 1 && Number(edge) <= 9999 ? Number(edge) : 1;
  const fiveAxis = isFiveAxisSystem(state.system);
  const metadata = {};
  const edgeChanges = {};
  for (const [key, value] of Object.entries(changes || {})) {
    if (key === 'name' || key === 'shape' || key === 'assembly') metadata[key] = value;
    else edgeChanges[key] = value;
  }
  const next = edgeNumber === 1
    ? { ...current, ...metadata, ...edgeChanges }
    : { ...current, ...metadata, edges: { ...(current.edges || {}), [edgeNumber]: { ...(current.edges?.[edgeNumber] || {}), ...edgeChanges } } };
  if (edgeNumber === 1 && next.edges) {
    next.edges = { ...next.edges };
    delete next.edges[1];
    if (!Object.keys(next.edges).length) delete next.edges;
  }
  const editedTool = toolEdgeData(next, edgeNumber);
  if (Object.hasOwn(changes, 'physicalLength') && 334 + editedTool.physicalLength * 2.1 < 334 * .05) {
    toast('实际刀长差使刀柄长度不足，请调整实际刀长差。'); return false;
  }
  if (fiveAxis && Object.hasOwn(changes, 'cuttingLength')) {
    const cutter = resolveMillCutter({ ...editedTool, shape: editedTool.shape || (number === 2 ? 'ball' : 'flat') });
    if (editedTool.cuttingLength < cutter.crownHeight || editedTool.cuttingLength <= 0) {
      toast(`有效刃长须为正数，并覆盖刀尖轮廓高度 ${cutter.crownHeight.toFixed(3)} mm。`); return false;
    }
  }
  if (fiveAxis && next.assembly != null) {
    for (const d of toolEdgeNumbers(next)) {
      const geometry = toolEdgeData(next, d);
      const assembly = resolveMillAssembly({ ...geometry, assembly: next.assembly, shape: geometry.shape || (number === 2 ? 'ball' : 'flat') });
      if (assembly.issue) { toast(`D${d} · ${assembly.issue}`); return false; }
    }
  }
  const activeEdge = physicalToolEdge(state.modal);
  const active = mount || (scene.mountedTool === number && (!fiveAxis || activeEdge === edgeNumber || edgeNumber === 1 || Object.keys(metadata).length > 0));
  const tool = fiveAxis ? toolEdgeData(next, mount ? edgeNumber : activeEdge) : editedTool;
  const machine = currentMachinePosition();
  const rotary = currentRotaryPosition();
  const shift = isMillSystem(state.system) ? [0,0,tool.physicalLength || 0] : [tool.physicalX || 0,0,tool.physicalZ || 0];
  const tip = machine.map((value,i) => value - shift[i]);
  if (active && !modelMotionReady([{ p:tip, machine, rotary, toolLength:tool.physicalLength || 0 }])) return false;
  state.controllerData.tools[number] = next;
  state.selectedTool = number;
  state.selectedEdge = edgeNumber;
  if (mount) {
    state.controllerData.setupTool = number;
    if (state.system === 'mill') { settings.tool = number; persist(); }
    if (state.system === 'turn') state.modal.offset = number;
  }
  if (active) {
    state.modal.tool = number;
    if (fiveAxis && mount) { state.modal.d = edgeNumber; state.modal.physicalEdge = edgeNumber; }
    state.manualPosition = tip;
    state.manualRotary = rotary;
    state.manual = true;
    state.visualToolKey = null;
    scene.makeTool(number, tool);
  }
  saveControllerData();
  invalidateExecution();
  updateConfiguration();
  updateCoordinates();
  return true;
}

function removeToolEdge(number, edge) {
  const edgeNumber = Number(edge);
  if (edgeNumber <= 1) { toast('D1 为 T 级默认刀沿，不能删除。'); return false; }
  const reason = toolEditReason();
  if (reason) { toast(reason); return false; }
  if (scene.mountedTool === number && isFiveAxisSystem(state.system) && (Number(state.modal?.d) || 1) === edgeNumber) {
    toast(`T${number} D${edgeNumber} 正在使用，请先切换到其他刀沿或换刀。`); return false;
  }
  const tool = state.controllerData.tools[number];
  if (!tool?.edges?.[edgeNumber]) { toast(`T${number} 未配置 D${edgeNumber}。`); return false; }
  const next = { ...tool, edges: { ...tool.edges } };
  delete next.edges[edgeNumber];
  if (!Object.keys(next.edges).length) delete next.edges;
  state.controllerData.tools[number] = next;
  state.selectedTool = number;
  state.selectedEdge = 1;
  saveControllerData();
  invalidateExecution();
  updateConfiguration();
  updateCoordinates();
  return true;
}

function showTools(selected = scene.mountedTool || 1, selectedEdge = state.selectedEdge || 1) {
  const tools = state.controllerData.tools;
  const number = Number.isInteger(selected) ? selected : scene.mountedTool || 1;
  const tool = tools[number];
  if (!tool) return;
  const edgeNumbers = toolEdgeNumbers(tool);
  const edge = edgeNumbers.includes(Number(selectedEdge)) ? Number(selectedEdge) : 1;
  state.selectedTool = number;
  state.selectedEdge = edge;
  const edgeTool = toolEdgeData(tool, edge);
  const turning = state.system === 'turn';
  const fiveAxis = isFiveAxisSystem(state.system);
  const shape = tool.shape || (number === 2 ? 'ball' : 'flat');
  const assemblyFields = [['shankDiameter', '实测刀杆直径 / mm'], ['holderDiameter', '实测刀柄外径 / mm'], ['holderStart', '刀柄起点距刀尖 / mm']];
  const cutter = resolveMillCutter({ ...edgeTool, shape });
  const assembly = resolveMillAssembly({ ...edgeTool, assembly: tool.assembly, shape }, cutter);
  const defaultShank = (cutter.endRadius * 1.8).toFixed(3);
  const defaultStart = (182 / 2.1 + (Number(edgeTool.physicalLength) || 0)).toFixed(3);
  const options = Array.from({length:32}, (_,i) => {
    const n = i + 1;
    return `<option value="${n}" ${n === number ? 'selected' : ''}>T${String(n).padStart(2,'0')} · ${escapeHtml(toolDisplayName(n, tools[n] || {}))}${scene.mountedTool === n ? '（在位）' : ''}</option>`;
  }).join('');
  const fields = toolFields().map(([key,label]) => `<label class="field">${label}<input type="number" name="${key}" step="${key === 'orientation' ? '1' : 'any'}" ${key === 'orientation' ? 'min="1" max="9"' : key === 'radius' ? 'min="0.001"' : ''} value="${Number(edgeTool[key]) || 0}" required></label>`).join('');
  const edgeOptions = edgeNumbers.map(value => `<option value="${value}" ${value === edge ? 'selected' : ''}>D${value}</option>`).join('');
  const nextEdge = edgeNumbers.find(value => value > edge) || (edgeNumbers.at(-1) || 1) + 1;
  openDrawer('刀具管理', `<div class="field-row"><label class="field">刀号<select id="library-tool">${options}</select></label><label class="field">刀沿<select id="library-edge">${edgeOptions}</select></label></div>
    <div class="field-row tool-edge-create-row"><label class="field">新建刀沿号<input id="library-new-edge" type="number" min="1" max="9999" step="1" value="${nextEdge}"></label><button class="secondary-button" id="library-add-edge" type="button"><i data-lucide="plus"></i>新建 D 刀沿</button></div>
    <form id="library-form"><label class="field">刀具名称<input name="name" maxlength="48" placeholder="${escapeHtml(toolDisplayName(number,{...tool,name:''}))}" value="${escapeHtml(tool.name || '')}"></label>
    ${turning ? '' : `<label class="field">刀具形状<select name="shape"><option value="flat">平底</option><option value="ball">球头</option><option value="bull">圆角刀${fiveAxis ? '' : '（联动显示）'}</option><option value="taper-ball">锥球刀${fiveAxis ? '' : '（联动显示）'}</option></select></label>`}
    <div class="tool-library-grid">${fields}</div>
    <div class="tool-library-grid" id="library-special-fields" hidden></div><p class="field-help" id="library-shape-note" hidden>圆角刀、锥球刀用于联动显示，尚未实现这两种刀型的去料包络。</p>
    ${fiveAxis ? `<p class="field-help" id="library-assembly-source">${assembly.source === 'measured' ? '刀具总成 · 已登记实测尺寸' : `刀具总成 · 仿真默认尺寸（刀杆 Ø${defaultShank} mm，刀柄起点 ${defaultStart} mm，刀柄为分段外形）`}</p>
    ${assembly.issue ? `<p class="field-help">登记尺寸无效。${escapeHtml(assembly.issue)}</p>` : ''}
    <div class="tool-library-grid">${assemblyFields.map(([key, label]) => `<label class="field">${label}<input type="number" name="${key}" step="any" min="0" value="${Number.isFinite(tool.assembly?.[key]) ? tool.assembly[key] : ''}"></label>`).join('')}</div>
    <p class="field-help">三项留空时使用仿真默认尺寸。实测总成按 T 刀具保存，各 D 刀沿共用。刀杆从有效刃长末端延伸至刀柄起点。</p>` : ''}
    <button class="primary-button" type="submit"><i data-lucide="save"></i>保存刀具参数</button>
    <button class="secondary-button" type="submit" data-tool="${number}"><i data-lucide="drill"></i>保存并装入 T${number}</button>
    <button class="secondary-button" id="library-delete-edge" type="button" ${edge === 1 ? 'disabled' : ''}><i data-lucide="trash-2"></i>删除 D${edge}</button>
    <p class="field-help" role="status">${toolEditReason() || `当前编辑 T${number} D${edge}。名称和刀型属于 T 级，几何与磨损参数按 D 刀沿保存；长度与半径单位为 mm。`}</p></form>`, 'tools');
  const form = $('#library-form');
  const specialFields = [['cornerRadius', '圆角半径 R / mm'], ['ballRadius', '球头半径 R / mm'], ['taperAngle', '锥半角 / °'], ['cuttingLength', '切削刃长 / mm']];
  const specialValues = { cornerRadius: Number(edgeTool.cornerRadius) || 0, ballRadius: Number(edgeTool.ballRadius) || 0, taperAngle: Number(edgeTool.taperAngle ?? (fiveAxis ? 3 : 0)) || 0, cuttingLength: Number(edgeTool.cuttingLength) || 35 };
  const shownSpecialFields = shape => fiveAxis
    ? specialFields.filter(([name]) => name === 'cuttingLength' || (name === 'cornerRadius' && shape === 'bull') ||
      (name === 'ballRadius' && ['ball', 'taper-ball'].includes(shape)) || (name === 'taperAngle' && shape === 'taper-ball'))
    : (['bull', 'taper-ball'].includes(shape) ? specialFields : []);
  if (!turning) {
    form.elements.shape.value = shape;
    const renderSpecialFields = () => {
      for (const [key] of specialFields) {
        const input = form.elements.namedItem(key);
        if (input && Number.isFinite(input.valueAsNumber)) specialValues[key] = input.valueAsNumber;
      }
      const visibleFields = shownSpecialFields(form.elements.shape.value);
      const group = $('#library-special-fields');
      group.hidden = !visibleFields.length;
      $('#library-shape-note').hidden = fiveAxis || !visibleFields.length;
      group.innerHTML = visibleFields.map(([key, label]) => `<label class="field">${label}<input type="number" name="${key}" step="any" min="${fiveAxis && key === 'cuttingLength' ? .001 : 0}" value="${specialValues[key]}" required></label>`).join('');
    };
    form.elements.shape.onchange = renderSpecialFields;
    renderSpecialFields();
  }
  $('#library-tool').onchange = event => showTools(Number(event.target.value), state.selectedEdge);
  $('#library-edge').onchange = event => showTools(number, Number(event.target.value));
  $('#library-add-edge').onclick = () => {
    const newEdge = Number($('#library-new-edge').value);
    if (!Number.isInteger(newEdge) || newEdge < 1 || newEdge > 9999) { toast('D 刀沿号必须是 1–9999 的整数。'); return; }
    if (toolEdgeNumbers(state.controllerData.tools[number]).includes(newEdge)) { toast(`T${number} 已存在 D${newEdge}。`); return; }
    const copy = { ...toolEdgeData(state.controllerData.tools[number], edge) };
    delete copy.name; delete copy.shape; delete copy.edges; delete copy.assembly;
    if (writeTool(number, copy, false, newEdge)) showTools(number, newEdge);
  };
  $('#library-delete-edge').onclick = () => { if (removeToolEdge(number, edge)) showTools(number, 1); };
  form.onsubmit = event => {
    event.preventDefault();
    const values = {name:form.elements.namedItem('name').value.trim()};
    if (!turning) values.shape = form.elements.shape.value;
    for (const [field] of toolFields()) values[field] = form.elements.namedItem(field).valueAsNumber;
    if (!turning) for (const [field] of shownSpecialFields(values.shape)) values[field] = form.elements.namedItem(field).valueAsNumber;
    if (Object.entries(values).some(([field, value]) => field !== 'name' && field !== 'shape' && !Number.isFinite(value))) {
      toast('刀具参数必须是有效数值。'); return;
    }
    if (Object.entries(values).some(([field, value]) => ['radius', 'cornerRadius', 'ballRadius', 'cuttingLength'].includes(field) && value < 0)) {
      toast('刀具半径和切削刃长不能为负数。'); return;
    }
    if (fiveAxis) {
      const inputs = assemblyFields.map(([key]) => form.elements.namedItem(key));
      if (inputs.some(input => input.value !== '')) {
        values.assembly = Object.fromEntries(inputs.map(input => [input.name, input.valueAsNumber]));
      } else if (tool.assembly != null) values.assembly = null;
    }
    if (!writeTool(number, values, event.submitter?.hasAttribute('data-tool'), edge)) return;
    showTools(number, edge);
    $('#library-form [role=status]').textContent = `T${number} 参数已保存${scene.mountedTool === number ? ' · 当前在位' : ''}。`;
  };
}

function showStock() {
  const turning = state.system === 'turn';
  const fiveAxis = isFiveAxisSystem(state.system);
  let stagedMesh = settings.customStock ?? null;
  const names = turning ? ['直径 Ø', '轴向长度 Z'] : ['X 宽度', 'Y 长度', 'Z 高度'];
  const dimensions = turning ? settings.turnStock : settings.stock;
  const preformOption = fiveAxis ? '<option value="impeller-preform">AP238 叶轮预成形毛坯</option><option value="custom-mesh">自定义 STL 毛坯</option>' : '';
  const shapeField = turning ? '' : `<div class="field"><label for="stock-shape">毛坯形状</label><select id="stock-shape"><option value="box">长方体</option><option value="cylinder">圆柱体（X / Y 为直径）</option>${preformOption}</select></div>`;
  const modeField = !isFiveAxisSystem(state.system) ? '' : `<div class="field"><label for="stock-simulation">仿真方式</label><select id="stock-simulation"><option value="cut">三维体素去料</option><option value="sweep">仅刀路联动（不去料）</option></select></div>
    <div id="voxel-resolution-field"><div class="field"><label for="voxel-resolution">目标体素尺寸 / mm</label><input id="voxel-resolution" type="number" min="${minimumVoxelResolutionMm}" max="4" step="any" value="${settings.voxelResolutionMm}" required><p class="field-help">0.25 mm 可分辨更细的槽和薄壁。步距减半后，同一体积内的采样点增至八倍，大毛坯的显示重建会变慢。</p></div><label class="check-field"><input id="voxel-display-smooth" type="checkbox" ${settings.voxelDisplaySmooth ? 'checked' : ''}>显示平滑曲面（仅为显示重建，去料统计仍按体素）</label></div>`;
  openDrawer('工件与坐标', `<p class="drawer-intro">设置毛坯尺寸与材质，单位为毫米。G54 原点放在铣削毛坯顶面或车削主轴中心。</p><form id="stock-form"><div class="field"><label for="material">工件材质</label><select id="material"><option>铝合金</option><option>钢</option><option>Ti6Al4V</option><option>工程塑料</option></select></div>${shapeField}<div class="field-row">${names.map((name, i) => `<div class="field"><label for="stock-${i}">${name}</label><input id="stock-${i}" type="number" min="1" max="500" step="1" value="${dimensions[i]}" required></div>`).join('')}</div>${modeField}<p class="field-help">尺寸范围 1–500 mm。应用后同步更新工件几何与刀具位置。</p><button class="primary-button" type="submit"><i data-lucide="check"></i>应用工件</button></form>`, 'settings');
  $('#material').value = settings.material;
  if (!turning) {
    const container = document.createElement('div');
    container.className = 'field';
    container.innerHTML = '<label for="fixture-boxes">矩形夹具 / mm</label><textarea id="fixture-boxes" rows="3" placeholder="中心X 中心Y 中心Z 尺寸X 尺寸Y 尺寸Z"></textarea><p class="field-help">每行一个夹具体，六个数值以空格分隔。中心以毛坯顶面中心为原点，沿工件 XYZ 轴测量。留空表示无夹具。</p>';
    $('#stock-form button[type=submit]').before(container);
    $('#fixture-boxes').value = settings.fixtureBoxes.map(box => [...box.center, ...box.size].join(' ')).join('\n');
  }
  if (!turning) {
    $('#stock-shape').value = scene.stockShape || 'box';
    if (fiveAxis) {
      const field = document.createElement('div');
      field.id = 'custom-stock-field';
      field.className = 'field';
      field.innerHTML = '<label for="custom-stock-file">本地 STL</label><input id="custom-stock-file" type="file" accept=".stl"><p class="field-help">请以毫米导出封闭 STL。保留原轴方向，将边界框顶面中心作为工件原点。</p><p id="custom-stock-status" class="field-help" role="status"></p>';
      $('#stock-shape').closest('.field').after(field);
    }
    const refreshShape = () => {
      const cylinder = $('#stock-shape').value === 'cylinder';
      const preform = $('#stock-shape').value === impellerShape;
      const custom = $('#stock-shape').value === CUSTOM_STOCK_SHAPE;
      if (fiveAxis) {
        $('#custom-stock-field').hidden = !custom;
        $('#custom-stock-status').textContent = stagedMesh ? stagedMesh.name + ' · ' + stagedMesh.dimensions.join(' × ') + ' mm' : '请选择本地 STL 文件。';
      }
      $('label[for="stock-0"]').textContent = cylinder ? '直径 Ø' : names[0];
      $('label[for="stock-1"]').textContent = cylinder ? 'Y 同直径' : names[1];
      for (const [index, value] of IMPELLER_STOCK_DIMENSIONS.entries()) {
        const field = $(`#stock-${index}`);
        field.disabled = preform || custom || (cylinder && index === 1);
        if (preform) field.value = value;
        else if (custom && stagedMesh) field.value = stagedMesh.dimensions[index];
      }
      if (cylinder) $('#stock-1').value = $('#stock-0').value;
    };
    $('#stock-shape').onchange = refreshShape;
    $('#stock-0').oninput = refreshShape;
    if (fiveAxis) $('#custom-stock-file').onchange = async event => {
      const input = event.currentTarget, file = input.files?.[0];
      if (!file) return;
      stagedMesh = null;
      $('#custom-stock-status').textContent = '正在读取 ' + file.name + '…';
      try {
        if (file.size > MAX_STL_BYTES) throw new Error('请选择不超过 5 MB 的本地 STL 毛坯。');
        const mesh = parseCustomStockStl(await file.arrayBuffer(), file.name);
        if (!input.isConnected || input.files?.[0] !== file) return;
        stagedMesh = mesh;
        refreshShape();
      } catch (error) {
        if (!input.isConnected || input.files?.[0] !== file) return;
        input.value = '';
        $('#custom-stock-status').textContent = error.message;
      }
    };
    refreshShape();
  }
  const mode = $('#stock-simulation');
  const resolution = $('#voxel-resolution');
  const displaySmooth = $('#voxel-display-smooth');
  if (mode) {
    mode.value = settings.sweepOnly ? 'sweep' : 'cut';
    const refreshMode = () => {
      const sweepOnly = mode.value === 'sweep';
      $('#voxel-resolution-field').hidden = sweepOnly;
      resolution.disabled = sweepOnly;
    };
    mode.onchange = refreshMode;
    refreshMode();
  }
  $('#stock-form').onsubmit = async event => {
    event.preventDefault();
    if (!turning && modelMotionBusy()) { toast(modelBusyReason()); return; }
    let fixtures = [];
    if ($('#fixture-boxes')) {
      try {
        const lines = $('#fixture-boxes').value.trim().split(/\r?\n/).filter(line => line.trim());
        fixtures = normalizeFixtureBoxes(lines.map(line => {
          const values = line.trim().split(/[\s,，]+/).map(Number);
          return { center: values.slice(0, 3), size: values.slice(3) };
        }));
      } catch (error) { toast(error.message); return; }
    }
    const selectedShape = turning ? 'cylinder' : $('#stock-shape').value;
    if (selectedShape === CUSTOM_STOCK_SHAPE) {
      try {
        if (!stagedMesh) throw new Error('请先选择并载入封闭的本地 STL 毛坯。');
        if (mode.value !== 'sweep') checkCustomStockResolution(stagedMesh, resolution.valueAsNumber);
      } catch (error) { toast(error.message); return; }
    }
    if (selectedShape === impellerShape && !impellerStockMesh) {
      try { await loadImpellerStockMesh(); }
      catch (error) { toast(error.message); return; }
      if (!event.target.isConnected || !isFiveAxisSystem(state.system)) return;
    }
    const priorSettings = settings;
    settings = { ...settings };
    settings[turning ? 'turnStock' : 'stock'] = selectedShape === CUSTOM_STOCK_SHAPE
      ? [...stagedMesh.dimensions] : names.map((_name, i) => Number($(`#stock-${i}`).value));
    if (!turning) {
      settings.fixtureBoxes = fixtures;
      settings.stockShape = selectedShape;
      if (selectedShape === CUSTOM_STOCK_SHAPE) settings.customStock = stagedMesh;
      if (settings.stockShape === 'cylinder') settings.stock[1] = settings.stock[0];
    }
    if (mode) {
      settings.sweepOnly = mode.value === 'sweep';
      settings.voxelResolutionMm = voxelSettings({ voxelResolutionMm: resolution.valueAsNumber }, settings).voxelResolutionMm;
      settings.voxelDisplaySmooth = !!displaySmooth?.checked;
    }
    settings.material = $('#material').value;
    if (selectedShape === CUSTOM_STOCK_SHAPE) {
      try { scene.makeStock(settings.stock, state.points, stockOptions()); }
      catch (error) { settings = priorSettings; toast(error.message); return; }
    }
    if (isFiveAxisSystem(state.system) && state.points.some(point => point.workSegment || point.machineCoordinates)) {
      const position = currentPosition(), rotary = currentRotaryPosition();
      state.manual = true;
      state.manualPosition = position;
      state.manualRotary = rotary;
      state.progress = 0;
      const preview = compile();
      state.points = preview.points;
      state.sourcePoints = [...preview.points];
      state.issue = preview.issue;
      invalidateExecution();
    }
    if (selectedShape !== CUSTOM_STOCK_SHAPE) scene.makeStock(turning ? settings.turnStock : settings.stock, state.points, stockOptions());
    scene.setPath(state.points);
    updateCoordinates();
    const saved = persist();
    renderCode();
    closeDrawer();
    if (saved) toast('工件预览已更新');
  };
}

function showMachineAxisLimits() {
  const model = getMachineModel(scene.modelId);
  if (!model || state.modelLoading || modelMotionBusy()) { toast(modelBusyReason()); return; }
  const saved = settings.machineAxisLimits[model.id] || {};
  const rows = model.definition.axes.map(axis => {
    const id = axis.name;
    const limits = saved[id];
    const unit = axis.unit === 'deg' ? '°' : 'mm';
    const length = axis.strokeLength ? ` · 额定行程 ${axis.strokeLength} mm` : '';
    const mode = axis.coordinateMode === 'diameter' ? ' · 直径值' : '';
    return `<fieldset class="axis-limit-row"><legend>${id} 轴（${unit}${mode}）${length}</legend>
      <div class="field-row"><div class="field"><label for="limit-${id}-min">下限</label><input id="limit-${id}-min" type="number" step="any" value="${limits?.min ?? ''}"></div>
      <div class="field"><label for="limit-${id}-max">上限</label><input id="limit-${id}-max" type="number" step="any" value="${limits?.max ?? ''}"></div></div>
      <div class="field"><label for="limit-${id}-source">参数来源</label><input id="limit-${id}-source" value="${escapeHtml(limits?.source || '')}"></div></fieldset>`;
  }).join('');
  openDrawer('机床轴限位', `<p>${escapeHtml(model.name)}</p><p class="field-help">按机床坐标填写已核对的下限、上限及来源。三个字段留空可取消该轴的自定义限位。</p>
    <form id="axis-limit-form">${rows}<p id="axis-limit-error" role="alert"></p><button class="primary-button" type="submit">保存轴限位</button></form>`, 'settings');
  $('#axis-limit-form').onsubmit = event => {
    event.preventDefault();
    const message = $('#axis-limit-error');
    if (state.modelLoading || scene.modelId !== model.id || modelMotionBusy()) { message.textContent = modelBusyReason(); return; }
    const input = {};
    for (const axis of model.definition.axes) {
      const min = $('#limit-' + axis.name + '-min'), max = $('#limit-' + axis.name + '-max');
      const source = $('#limit-' + axis.name + '-source').value.trim();
      if (min.value || max.value || source) input[axis.name] = { min: min.valueAsNumber, max: max.valueAsNumber, source, unit: axis.unit };
    }
    try { settings.machineAxisLimits[model.id] = normalizeMachineAxisLimits(model.id, input); }
    catch (error) { message.textContent = error.message; return; }
    persist();
    invalidateExecution();
    showSettings();
    toast('已保存当前机床的轴限位。');
  };
}

function showSettings() {
  openDrawer('工作台设置', `<p class="drawer-intro">数控加工、程序、工件、刀具和视图均在此工作台内操作。</p><div class="info-list"><div><span>控制系统</span><b>${controllerLabel(state.system)}</b></div><div><span>轴配置</span><b>${isFiveAxisSystem(state.system) ? 'X / Y / Z / A / C · 五轴' : isMillSystem(state.system) ? 'X / Y / Z · 三轴' : 'X / Z · 两轴'}</b></div><div><span>模型</span><b data-machine-model-name>${escapeHtml(getMachineModel(scene.modelId)?.name || '原有模型')}</b></div><div><span>程序点</span><b>${state.points.length.toLocaleString()}</b></div></div><section class="machine-model-setting" aria-labelledby="machine-model-label"><div class="field"><label id="machine-model-label" for="machine-model">机床模型</label><select id="machine-model" aria-describedby="machine-model-status">${modelsForSystem(state.system).map(model => `<option value="${model.id}">${escapeHtml(model.name)}</option>`).join('')}</select></div><progress id="machine-model-progress" max="1" hidden aria-label="机床模型加载进度"></progress><p class="field-help" id="machine-model-status" role="status" aria-live="polite"></p><p class="field-help">模型按控制系统分别保存。五轴 DMG75 的 A/C 方向与行程明确标注为待厂家数据确认。</p></section><p class="section-label">显示</p><button class="secondary-button" id="setting-shadow"><i data-lucide="sun"></i>${settings.shadows ? '关闭' : '开启'}柔和阴影</button><button class="secondary-button" id="setting-stock"><i data-lucide="box"></i>工件尺寸与材质</button>`, 'settings');
  const limitations = document.createElement('details');
  limitations.id = 'machine-model-limitations';
  limitations.innerHTML = '<summary>模型适用范围</summary><p class="field-help" id="machine-model-calibration"></p>';
  $('.machine-model-setting').append(limitations);
  const limitsButton = document.createElement('button');
  limitsButton.id = 'machine-axis-limits';
  limitsButton.className = 'secondary-button';
  limitsButton.textContent = '编辑机床轴限位';
  limitsButton.onclick = showMachineAxisLimits;
  $('.machine-model-setting').append(limitsButton);
  $('#machine-model').onchange = () => switchMachineModel($('#machine-model').value);
  $('#setting-shadow').onclick = () => { settings.shadows = !settings.shadows; scene.renderer.shadowMap.enabled = settings.shadows; persist(); showSettings(); };
  $('#setting-stock').onclick = showStock;
  if (state.system === 'mill') {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'secondary-button'; button.id = 'setting-stock-clearance';
    button.textContent = '检查当前刀杆、刀柄与剩余毛坯';
    const result = document.createElement('p');
    result.className = 'field-help'; result.id = 'stock-clearance-result'; result.setAttribute('role', 'status');
    $('.machine-model-setting').append(button, result);
    button.onclick = () => {
      if (state.running || scene.isToolChanging()) { result.textContent = '请先暂停运动，再检查当前姿态。'; return; }
      const check = scene.inspectNonCuttingToolStockCollision();
      if (check.status === 'unavailable') { result.textContent = check.reason; return; }
      const hits = check.contacts.map(hit =>
        `${hit.component === 'shank' ? '刀杆' : '刀柄'}在工件坐标 (${hit.positionMm.map(n => n.toFixed(2)).join(', ')}) mm 与剩余毛坯重叠`);
      result.textContent = hits.length ? `当前姿态：${hits.join('；')}。` : '当前姿态的刀杆、刀柄与剩余毛坯无重叠。';
    };
  }
  if (scene.modelAdapter?.inspectCadInterference) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'secondary-button'; button.id = 'setting-cad-interference';
    button.textContent = '检查当前主轴与转台、夹具的干涉';
    const result = document.createElement('p');
    result.className = 'field-help'; result.id = 'cad-interference-result'; result.setAttribute('role', 'status');
    $('#setting-stock').after(button, result);
    button.onclick = async () => {
      if (state.running || scene.isToolChanging()) { result.textContent = '请先暂停运动，再检查当前姿态。'; return; }
      button.disabled = true;
      try {
        const fixtures = scene.stock.children.filter(object => object.userData.fixture);
        const checked = await scene.modelAdapter.inspectCadInterference(fixtures);
        const description = checked.contacts.map(pair =>
          `${pair.firstPart}（${pair.first}）与 ${pair.secondPart}（${pair.second}，${pair.kind === 'surface' ? '三角面接触' : '包含'}）`).join('、');
        result.textContent = description ? `当前姿态查到 ${checked.contacts.length} 对干涉：${description}。`
          : `当前姿态已检查 ${checked.pairs} 对部件，未检出三角面接触或已确认包含。`;
        if (checked.uncertain.length) result.textContent += ` ${checked.uncertain.length} 对的网格开口或射线结果不一致，包含关系待核实。`;
      } catch (error) { result.textContent = '当前姿态检查未完成。' + error.message; }
      finally { button.disabled = false; }
    };
  }
  updateModelControls();
}

function showHelp() {
  openDrawer('操作帮助', `<p class="drawer-intro">加工视图、视窗、手动点动、回放、工件和测量都由独立工作台处理。</p><div class="info-list help-shortcuts"><div><span>开始 / 暂停回放</span><kbd>Space</kbd></div><div><span>复位回放</span><kbd>R</kbd></div><div><span>适合窗口</span><kbd>F</kbd></div><div><span>打开程序</span><kbd>Ctrl O</kbd></div><div><span>关闭面板</span><kbd>Esc</kbd></div><div><span>旋转机床</span><b>鼠标左键拖动</b></div><div><span>平移视图</span><b>鼠标右键拖动</b></div><div><span>缩放视图</span><b>鼠标滚轮</b></div><div><span>测量</span><b>选择两个模型表面点</b></div><div><span>手动点动</span><b>控制面板 · 选择轴与步距</b></div></div><button class="primary-button" id="help-controller"><i data-lucide="keyboard"></i>打开 CNC 操作面板</button>`, '');
  $('#help-controller').onclick = showController;
  if (isFiveAxisSystem(state.system)) {
    const coverage = getSinumerikSemanticCoverage().map(row =>
      `<details><summary>${escapeHtml(row.syntax.join(' · '))}</summary><p>${escapeHtml(row.behavior)}</p><p>${escapeHtml(row.limits)}</p></details>`).join('');
    $('#help-controller').insertAdjacentHTML('afterend',
      `<section aria-label="840D sl 指令支持范围"><h3>840D sl 指令支持范围</h3>${coverage}</section>`);
  }
}

function saveText(text, name) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`已请求导出 ${name}`);
}

function openProgram() {
  if (!state.loaded) { toast('正在载入机床，请稍候。'); return; }
  $('#file-input').click();
}

function canonicalCheckpointValue(value) {
  if (Array.isArray(value)) return value.map(canonicalCheckpointValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalCheckpointValue(value[key])]));
}

function checkpointFingerprint(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(canonicalCheckpointValue(value));
  let first = 0x811c9dc5, second = 0x9e3779b9;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    first = Math.imul(first ^ unit, 0x01000193);
    second = Math.imul(second ^ (unit + index), 0x85ebca6b);
  }
  return `${text.length}-${(first >>> 0).toString(16)}-${(second >>> 0).toString(16)}`;
}

function checkpointProgramSignature(name, text) {
  return checkpointFingerprint(`${name}\0${text.replace(/^\uFEFF/, '')}`);
}

function checkpointControllerSignature(controller = {}) {
  const programs = Object.entries(controller.operatePrograms || {}).sort(([left], [right]) => left.localeCompare(right))
    .map(([name, text]) => [name, checkpointFingerprint(typeof text === 'string' ? text : String(text))]);
  return checkpointFingerprint({
    tools: controller.tools || {}, workOffsets: controller.workOffsets || {},
    variables: controller.variables || {},
    ...(validMachineOrigin(controller.machineOrigin) ? { machineOrigin: controller.machineOrigin } : {}),
    programs, subroutines: controller.programs || {},
  });
}

function workspaceCheckpointStockConfig(workspace, customStock) {
  const incoming = workspace.settings || {};
  if (!Array.isArray(incoming.stock) || incoming.stock.length !== 3 ||
      !incoming.stock.every(value => Number.isFinite(value) && value >= 1 && value <= 500)) {
    throw new Error('工作区缺少有效的三维毛坯尺寸');
  }
  const preform = incoming.stockShape === impellerShape;
  const shape = preform ? impellerShape : customStock ? CUSTOM_STOCK_SHAPE : incoming.stockShape === 'cylinder' ? 'cylinder' : 'box';
  const dimensions = preform ? [...IMPELLER_STOCK_DIMENSIONS] : customStock ? [...customStock.dimensions] : [...incoming.stock];
  if (shape === 'cylinder') dimensions[1] = dimensions[0];
  const resolution = incoming.voxelResolutionMm;
  const chunkSize = incoming.voxelChunkSize;
  if (!Number.isFinite(resolution) || resolution < minimumVoxelResolutionMm || resolution > 4 || ![8, 16, 32].includes(chunkSize)) {
    throw new Error('工作区体素分辨率或分块尺寸无效');
  }
  return {
    width: dimensions[0], length: dimensions[1], depth: dimensions[2],
    resolution, chunkSize, shape, mesh: preform ? impellerStockMesh : customStock || null,
  };
}

async function preflightWorkspaceCheckpoint(workspace, machineAxisLimits, customStock, preparedCustomStock) {
  const checkpoint = workspace.checkpoint;
  if (!checkpoint) return null;
  if (checkpoint.format !== 'bo-cnc-process-checkpoint' || checkpoint.version !== 1 || workspace.system !== 'five-axis') {
    throw new Error('加工断点版本或所属系统不兼容');
  }
  if (workspace.settings?.sweepOnly === true) throw new Error('仅刀路联动模式不能载入去料断点。');
  if (typeof workspace.program?.name !== 'string' || typeof workspace.program?.text !== 'string' ||
      checkpoint.programSignature !== checkpointProgramSignature(workspace.program.name, workspace.program.text)) {
    throw new Error('加工断点对应的 NC 程序已更改');
  }
  if (!workspace.controller || typeof workspace.controller !== 'object' ||
      checkpoint.controllerSignature !== checkpointControllerSignature(workspace.controller)) {
    throw new Error('加工断点对应的刀表、零点或子程序已更改');
  }
  const selection = workspace.machineModels?.['five-axis'] || workspace.settings?.machineModels?.['five-axis'] || originalModelId('five-axis');
  if (checkpoint.machineModel !== selection) throw new Error('加工断点对应的机床模型已更改');
  const stockConfig = workspaceCheckpointStockConfig(workspace, customStock);
  if (stockConfig.shape === impellerShape) await loadImpellerStockMesh();
  if (stockConfig.shape === impellerShape) stockConfig.mesh = impellerStockMesh;
  if (!Number.isFinite(checkpoint.progress) || checkpoint.progress < 0 || checkpoint.progress > 1 ||
      !Number.isFinite(checkpoint.materialProgress) || checkpoint.materialProgress < 0 || checkpoint.materialProgress > 1 ||
      !Number.isFinite(checkpoint.executionProgress) || checkpoint.executionProgress < checkpoint.progress - 1e-8 || checkpoint.executionProgress > 1 ||
      !Number.isFinite(checkpoint.elapsed) || checkpoint.elapsed < 0 || !Number.isInteger(checkpoint.mountedTool) || checkpoint.mountedTool < 1 || checkpoint.mountedTool > 32 ||
      !Array.isArray(checkpoint.position) || checkpoint.position.length !== 3 || !checkpoint.position.every(Number.isFinite) ||
      !checkpoint.rotary || !Number.isFinite(checkpoint.rotary.A) || !Number.isFinite(checkpoint.rotary.C) ||
      typeof checkpoint.executionPrepared !== 'boolean' || typeof checkpoint.manual !== 'boolean' || !checkpoint.machine ||
      (checkpoint.collisionStop !== undefined && typeof checkpoint.collisionStop !== 'boolean') ||
      (checkpoint.collisionAlarm !== undefined && typeof checkpoint.collisionAlarm !== 'string') ||
      (checkpoint.collisionReport !== undefined && checkpoint.collisionReport !== null &&
        (typeof checkpoint.collisionReport !== 'object' || !Number.isInteger(checkpoint.collisionReport.segmentIndex) ||
          !Number.isInteger(checkpoint.collisionReport.sourceLine) || !['collision', 'unavailable'].includes(checkpoint.collisionReport.status))) ||
      (checkpoint.collisionStop === true && (!checkpoint.collisionAlarm || !checkpoint.collisionReport)) ||
      !['power', 'servoReady'].every(key => typeof checkpoint.machine[key] === 'boolean') ||
      !Array.isArray(checkpoint.machine.referenced) || checkpoint.machine.referenced.length !== 5 ||
      !checkpoint.machine.referenced.every(value => typeof value === 'boolean') ||
      typeof checkpoint.machine.resetRequired !== 'boolean' ||
      typeof checkpoint.blockSkip !== 'boolean' || typeof checkpoint.optionalStop !== 'boolean' ||
      typeof checkpoint.single !== 'boolean' ||
      !checkpoint.toolChange || typeof checkpoint.toolChange !== 'object' ||
      checkpoint.toolChange.mountedTool !== checkpoint.mountedTool ||
      !Array.isArray(checkpoint.toolChange.history) || !checkpoint.modal || typeof checkpoint.modal !== 'object') {
    throw new Error('加工断点运行状态字段无效');
  }
  if (checkpoint.executionPrepared && (!checkpoint.executionStart ||
      !Array.isArray(checkpoint.executionStart.position) || checkpoint.executionStart.position.length !== 3 ||
      !checkpoint.executionStart.position.every(Number.isFinite) || !checkpoint.executionStart.rotary ||
      !Number.isFinite(checkpoint.executionStart.rotary.A) || !Number.isFinite(checkpoint.executionStart.rotary.C) ||
      !checkpoint.executionStart.modal || typeof checkpoint.executionStart.modal !== 'object' ||
      !checkpoint.executionStart.tools || typeof checkpoint.executionStart.tools !== 'object' ||
      !checkpoint.executionStart.workOffsets || typeof checkpoint.executionStart.workOffsets !== 'object' ||
      (checkpoint.executionStart.machineOrigin !== undefined && !validMachineOrigin(checkpoint.executionStart.machineOrigin)) ||
      typeof checkpoint.executionStart.blockSkip !== 'boolean')) {
    throw new Error('加工断点缺少确定性重建刀路所需的起点状态');
  }
  if (!checkpoint.executionPrepared && checkpoint.executionProgress !== checkpoint.progress) {
    throw new Error('未准备的加工断点不能包含待恢复的执行游标');
  }
  scene.preflightMaterialState(checkpoint.materialState, stockConfig, preparedCustomStock);
  const { model, kinematics, rotaryAxes } = fiveAxisMachineConfiguration(selection);
  const importedOrigin = validMachineOrigin(workspace.controller.machineOrigin)
    ? workspace.controller.machineOrigin : kinematics.defaultMachineOrigin(stockConfig.depth);
  const limits = machineAxisLimits?.[model.id];
  let compiled = null;
  if (checkpoint.executionPrepared) {
    const start = checkpoint.executionStart;
    const options = {
      start: start.position, modal: start.modal, tools: start.tools, workOffsets: start.workOffsets,
      machineOrigin: validMachineOrigin(start.machineOrigin) ? start.machineOrigin : importedOrigin,
      machineKinematics: kinematics,
      machineModelId: model.id,
      blockSkip: start.blockSkip, toolTableSize: kinematics.toolTableSize,
      rotaryAxes, rotaryLimits: kinematics.rotaryLimits,
      stockHeight: stockConfig.depth,
    };
    compiled = workspace.program.text.length > persistentProgramLimit
      ? await interpretSinumerikAsync(workspace.program.text, options)
      : interpretSinumerik(workspace.program.text, options);
    if (compiled.issue) throw new Error(`断点程序无法重建：${compiled.issue}`);
    if (limits && Object.keys(limits).length) {
      for (const slice of machineMotionSlices(compiled.points)) {
        validateMachineAxisMotion(slice.points, limits, {
          machineOrigin: options.machineOrigin, interpolatePose: kinematics.interpolatePose, toolChangeLiftMm: MILL_TOOL_CHANGE_LIFT_MM,
        });
        if (slice.hasMore) await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
  }
  if (limits && Object.keys(limits).length) {
    const edge = checkpointMountedEdge(checkpoint, compiled?.points || []);
    const geometry = toolEdgeData(workspace.controller.tools?.[checkpoint.mountedTool], edge);
    validateMachineAxisMotion([{ p: checkpoint.position, rotary: checkpoint.rotary,
      toolLength: Number(geometry.physicalLength) || 0 }], limits, { machineOrigin: importedOrigin });
  }
  return { checkpoint, compiled };
}

async function waitForVoxelBaseline(system) {
  let attempts = 0;
  while (state.system === system && state.loaded && scene?.voxelMode && !scene.voxelBaselineReady) {
    if (++attempts > 3000) throw new Error('毛坯基准网格构建超时，未恢复工作区断点');
    await new Promise(resolve => setTimeout(resolve, 16));
  }
  if (state.system !== system || !state.loaded || !scene?.voxelBaselineReady) throw new Error('机床或毛坯在恢复期间发生变化');
}

function checkpointMountedEdge(checkpoint, points) {
  if (!checkpoint.toolChange.active || checkpoint.toolChange.swapped) return physicalToolEdge(checkpoint.modal);
  // M6 在交换前已读取新刀沿，实际主轴仍挂着上一段的刀具和刀沿。
  const index = points.findIndex(point => point.block === checkpoint.executedBlock && point.toolChange);
  for (let i = index - 1; i >= 0; i--) {
    if (points[i].tool === checkpoint.mountedTool && points[i].modal) return physicalToolEdge(points[i].modal);
  }
  return physicalToolEdge(checkpoint.executionStart?.modal);
}

async function restoreWorkspaceCheckpoint(checkpoint, preparedCompilation) {
  if (checkpoint.executionPrepared) {
    const start = checkpoint.executionStart;
    state.blockSkip = checkpoint.blockSkip;
    state.manual = true;
    state.manualPosition = [...start.position];
    state.manualRotary = { ...start.rotary };
    state.modal = structuredClone(start.modal);
    const initialTool = Number(start.modal.tool) || Number(state.controllerData.setupTool) || 1;
    scene.makeTool(initialTool, toolEdgeData(start.tools[initialTool], physicalToolEdge(start.modal)));
    const compiled = addSinumerikState(preparedCompilation);
    state.compiled = compiled;
    state.blocks = compiled.blocks;
    state.sourcePoints = [...compiled.points];
    state.points = state.blockSkip ? state.sourcePoints.filter(point => !point.skip) : [...state.sourcePoints];
    programs[state.system] = { text: state.text, name: state.name, points: state.points, issue: null };
  }

  scene.setPath(state.points, { preserveMaterial: true });
  scene.restoreMaterialState(checkpoint.materialState, {
    points: state.points, progress: checkpoint.materialProgress, toolIndex: checkpoint.mountedTool,
  });
  const mountedEdge = checkpointMountedEdge(checkpoint, state.points);
  const mountedGeometry = toolEdgeData(state.controllerData.tools[checkpoint.mountedTool], mountedEdge);
  scene.restoreToolChangeState(checkpoint.toolChange, {
    mountedTool: checkpoint.mountedTool, geometry: mountedGeometry,
    position: checkpoint.position, rotary: checkpoint.rotary,
  });
  state.executionStart = checkpoint.executionStart ? structuredClone(checkpoint.executionStart) : null;
  state.executionPrepared = checkpoint.executionPrepared;
  state.executedBlock = checkpoint.executedBlock;
  state.progress = checkpoint.progress;
  state.resumeProgress = checkpoint.executionProgress > checkpoint.progress + 1e-9
    ? checkpoint.executionProgress : null;
  state.elapsed = checkpoint.elapsed;
  state.manual = checkpoint.manual;
  state.manualPosition = [...checkpoint.position];
  state.manualRotary = { ...checkpoint.rotary };
  state.modal = { ...checkpoint.modal, spindle: 0, coolant: false };
  state.commandRpm = Number(state.modal.rpm) || 0;
  state.spindleDirection = Number(state.modal.spindle) || state.spindleDirection || 1;
  state.spindleOn = false;
  state.coolantOn = false;
  state.auxOverride = {};
  state.machinePower = checkpoint.machine.power;
  state.servoReady = checkpoint.machine.servoReady;
  state.referenced = [...checkpoint.machine.referenced];
  state.resetRequired = checkpoint.machine.resetRequired;
  state.emergencyStop = false;
  state.controlMode = ['AUTO', 'MDI', 'REF', 'JOG', 'HANDLE', 'EDIT'].includes(checkpoint.machine.controlMode)
    ? checkpoint.machine.controlMode : 'AUTO';
  state.blockSkip = checkpoint.executionPrepared ? checkpoint.executionStart.blockSkip : checkpoint.blockSkip;
  state.optionalStop = checkpoint.optionalStop;
  state.single = checkpoint.single;
  state.referenceReturn = false;
  state.dryRun = false;
  state.machineLock = false;
  state.collisionStop = checkpoint.collisionStop === true;
  state.collisionReport = checkpoint.collisionReport ? structuredClone(checkpoint.collisionReport) : null;
  state.alarm = state.collisionStop ? checkpoint.collisionAlarm : '';
  state.operateRecovery = state.collisionStop ? { alarm: state.alarm,
    next: '检查碰撞位置与刀具/毛坯设置后按 RESET 清除报警，再重新运行。' } : null;
  state.controllerMessage = typeof checkpoint.controllerMessage === 'string' ? checkpoint.controllerMessage : '';
  state.displayedVoxelProgress = checkpoint.progress;
  scene.setSpindleRunning(false);
  scene.setCoolant(false);
  setRunning(false);
  updateCoordinates();
  renderCode();
  renderCNCscreen();
}

function exportWorkspace() {
  const controller = structuredClone(state.controllerData);
  if (isFiveAxisSystem(state.system)) {
    if (!validMachineOrigin(controller.machineOrigin)) controller.machineOrigin = null;
    controller.operatePrograms = { ...controller.operatePrograms, ...sessionPrograms[state.system] };
    // 当前大程序已经完整放在program.text，其他会话大程序仍需随工作区一起导出。
    if (sessionPrograms[state.system]?.[state.name] === state.text) delete controller.operatePrograms[state.name];
  }
  const workspace = { format: 'bo-cnc-workspace', version: 4, system: state.system,
    program: { name: state.name, text: state.text }, settings: structuredClone(settings),
    machineModels: { ...settings.machineModels }, controller };
  // 设置在各系统间共享，工作区只携带当前系统实际使用的毛坯。
  if (!isFiveAxisSystem(state.system) && [CUSTOM_STOCK_SHAPE, impellerShape].includes(workspace.settings.stockShape)) {
    workspace.settings.stockShape = 'box';
  }
  if (workspace.settings.stockShape !== CUSTOM_STOCK_SHAPE) delete workspace.settings.customStock;
  if (isFiveAxisSystem(state.system) && scene?.voxelMode && scene.voxelStock && !state.mdiReturn) {
    const materialState = scene.exportMaterialState();
    const material = scene.inspectMaterialRemoval();
    const materialProgress = Math.max(0, Math.min(1, material.displayedProgress || 0));
    const progress = state.executionPrepared && !state.manual ? materialProgress : state.progress;
    const mountedTool = Number(scene.mountedTool) || Number(state.modal.tool) || 1;
    workspace.checkpoint = {
      format: 'bo-cnc-process-checkpoint', version: 1,
      programSignature: checkpointProgramSignature(state.name, state.text),
      controllerSignature: checkpointControllerSignature(controller),
      machineModel: scene.modelId || settings.machineModels['five-axis'],
      progress, materialProgress, executionProgress: state.resumeProgress ?? state.progress,
      elapsed: state.elapsed,
      ...(state.controllerMessage ? { controllerMessage: state.controllerMessage } : {}),
      ...(state.collisionStop ? {
        collisionStop: true,
        collisionAlarm: state.alarm,
        collisionReport: structuredClone(state.collisionReport),
      } : {}),
      position: [...(scene.isToolChanging() || state.manual ? (scene.currentPoint || currentPosition(progress)) : currentPosition(progress))],
      rotary: { ...currentRotaryPosition(progress) }, mountedTool, modal: structuredClone(state.modal),
      executionStart: state.executionStart ? structuredClone(state.executionStart) : null,
      executionPrepared: !!state.executionPrepared, manual: !!state.manual,
      executedBlock: Number.isInteger(state.executedBlock) ? state.executedBlock : -1,
      machine: {
        power: state.machinePower, servoReady: state.servoReady, referenced: [...state.referenced],
        resetRequired: state.resetRequired, controlMode: state.controlMode,
      },
      blockSkip: state.blockSkip, optionalStop: state.optionalStop, single: state.single,
      toolChange: scene.exportToolChangeState(), materialState,
    };
  }
  return workspace;
}

async function applyWorkspace(workspace) {
  if (modelMotionBusy() || state.modelLoading) {
    const error = state.modelLoading ? '请等待当前机床模型载入完成后再打开工作区。' : modelBusyReason();
    toast(error); return { loaded: false, blocked: true, error };
  }
  if (workspace?.format !== 'bo-cnc-workspace' || !['mill', 'turn', 'five-axis'].includes(workspace.system) || typeof workspace.program?.text !== 'string') {
    const error = '工作区格式不完整，需要加工系统与 NC 程序内容。';
    toast(error); return { loaded: false, error };
  }
  const system = workspace.system, incoming = workspace.settings || {};
  let fixtures, machineAxisLimits, customStock, preparedCustomStock;
  try {
    fixtures = normalizeFixtureBoxes(incoming.fixtureBoxes);
    machineAxisLimits = normalizeMachineLimitSettings(incoming.machineAxisLimits);
    if (incoming.stockShape === CUSTOM_STOCK_SHAPE) {
      if (!isFiveAxisSystem(system)) throw new Error('自定义 STL 毛坯适用于五轴工作区。');
      customStock = normalizeCustomStock(incoming.customStock);
      if (incoming.sweepOnly !== true) {
        const options = voxelSettings(incoming, settings);
        checkCustomStockResolution(customStock, options.voxelResolutionMm);
        preparedCustomStock = scene.prepareCustomStock(customStock, options);
      }
    }
  }
  catch (error) { toast(error.message); return { loaded: false, error: error.message }; }
  const preform = isFiveAxisSystem(system) && incoming.stockShape === impellerShape;
  if (preform) {
    try { await loadImpellerStockMesh(); }
    catch (error) { toast(error.message); return { loaded: false, error: error.message }; }
  }
  let checkpoint = null;
  try { checkpoint = await preflightWorkspaceCheckpoint(workspace, machineAxisLimits, customStock, preparedCustomStock); }
  catch (error) {
    const message = `工作区加工断点未载入：${error.message}`;
    toast(message); return { loaded: false, error: message };
  }
  const dimensions = (value, count, fallback) => Array.isArray(value) && value.length === count && value.every(v => Number.isFinite(v) && v >= 1 && v <= 500) ? [...value] : fallback;
  const selections = workspace.machineModels || incoming.machineModels || {};
  settings = { ...settings, ...incoming, fixtureBoxes: fixtures, machineAxisLimits,
    stock: preform ? [...IMPELLER_STOCK_DIMENSIONS] : customStock ? [...customStock.dimensions] : dimensions(incoming.stock, 3, settings.stock),
    turnStock: dimensions(incoming.turnStock, 2, settings.turnStock),
    stockShape: preform ? impellerShape : customStock ? CUSTOM_STOCK_SHAPE : incoming.stockShape === 'cylinder' ? 'cylinder' : 'box',
    customStock: customStock || null, sweepOnly: incoming.sweepOnly === true,
    ...voxelSettings(incoming, settings),
    tool: Number.isInteger(incoming.tool) && incoming.tool >= 1 && incoming.tool <= 32 ? incoming.tool : settings.tool,
    machineModels: { mill: selections.mill || originalModelId('mill'), turn: selections.turn || originalModelId('turn'), 'five-axis': selections['five-axis'] || originalModelId('five-axis') } };
  if (settings.stockShape === 'cylinder') settings.stock[1] = settings.stock[0];
  if (workspace.controller && typeof workspace.controller === 'object') {
    const defaults = defaultControllerData(isMillSystem(system) ? 'mill' : system), controller = workspace.controller;
    const previousController = controllerStore[system] || {};
    controllerStore[system] = { ...defaults, ...previousController, ...controller,
      workOffsets: { ...defaults.workOffsets, ...previousController.workOffsets, ...controller.workOffsets }, tools: { ...defaults.tools, ...previousController.tools, ...controller.tools },
      variables: { ...defaults.variables, ...previousController.variables, ...controller.variables }, programs: { ...defaults.programs, ...previousController.programs, ...controller.programs },
      operatePrograms: { ...previousController.operatePrograms, ...controller.operatePrograms } };
    const importedPrograms = controllerStore[system].operatePrograms || {};
    controllerStore[system].operatePrograms = {};
    sessionPrograms[system] ??= {};
    for (const [name, text] of Object.entries(importedPrograms)) {
      if (typeof text !== 'string') continue;
      if (text.length > persistentProgramLimit) sessionPrograms[system][name] = text;
      else controllerStore[system].operatePrograms[name] = text;
    }
    try { localStorage.setItem(controllerStorageKey, JSON.stringify(controllerStore)); }
    catch (error) { state.storageWarning = error.message; toast('工作区已载入内存；本地空间不足，请导出工作区保留配置。'); }
  }
  scene.renderer.shadowMap.enabled = settings.shadows;
  // 工作区的主程序直接交给系统载入，避免先编译旧程序、再重复编译大型叶轮文件。
  if (state.loaded && state.text) programs[state.system] = { text: state.text, name: state.name, points: state.sourcePoints, issue: state.issue };
  programs[system] = { name: workspace.program.name || 'PROGRAM.cnc', text: workspace.program.text.replace(/^\uFEFF/, '') };
  state.text = '';
  controllerStore[system] ??= defaultControllerData(isMillSystem(system) ? 'mill' : system);
  if (isFiveAxisSystem(system)) controllerStore[system].operateSelected = programs[system].name;
  $('#system').value = system;
  await loadSystem(system, preparedCustomStock);
  if (!state.loaded || state.system !== system) return { loaded: false, cancelled: true };
  if (checkpoint) {
    try {
      await waitForVoxelBaseline(system);
      await restoreWorkspaceCheckpoint(checkpoint.checkpoint, checkpoint.compiled);
    } catch (error) {
      const message = `工作区加工断点恢复失败：${error.message}`;
      toast(message); return { loaded: false, error: message };
    }
  }
  // 工作区明确选择了导入版本，同名NC目录也必须更新，防止再次执行时回到旧文本。
  if (isFiveAxisSystem(system)) rememberOperateProgram(state.name, state.text);
  const modelMessage = state.modelError;
  const settingsSaved = persist();
  if (modelMessage) toast(modelMessage);
  else if (!settingsSaved || state.storageWarning) toast('工作区已打开并可在本次会话使用；本地存储不足，请导出工作区保存配置。');
  else if (checkpoint) toast('加工断点已恢复；循环保持停止，可按 CYCLE START 继续。');
  else toast('已打开工作区，机床等待原有上电与示教操作。');
  return { loaded: true, restored: !!checkpoint, persisted: settingsSaved && !state.storageWarning, modelId: scene.modelId, modelError: state.modelError };
}

function applyFile(name, text, { keepPanel = false } = {}) {
  const operate = isFiveAxisSystem(state.system);
  if (operate && (state.running || state.mdiReturn || (state.executionPrepared && state.progress < 1))) {
    toast('通道正在执行或中断中。请完成程序或按 RESET 后再选择主程序。');
    return false;
  }
  const position = currentPosition();
  state.manualRotary = currentRotaryPosition();
  setRunning(false);
  state.manual = true; state.manualPosition = position;
  state.name = name;
  state.text = text.replace(/^\uFEFF/, '');
  state.controllerMessage = '';
  state.searchBuffer = '';
  state.searchLine = null;
  const preview = compile();
  state.points = preview.points;
  state.issue = preview.issue;
  state.sourcePoints = [...preview.points];
  if (!operate) state.blockSkip = false;
  programs[state.system] = { text: state.text, name, ...preview };
  if (operate) {
    // 选中主程序只改变 NC 通道的文件与预览，当前位置、已装刀具和毛坯继续沿用。
    state.progress = 0; state.elapsed = 0; state.blocks = [];
    state.controllerData.operateSelected = name;
    rememberOperateProgram(name, state.text);
    invalidateExecution();
  } else reset();
  scene.setPath(state.points, { preserveMaterial: operate });
  if (operate) { setRunning(false); updateCoordinates(); renderCode(); }
  $('#project-subtitle').textContent = `本地工作区 · ${name}`;
  if (!keepPanel) closeDrawer();
  if (preview.issue) { toast(preview.issue); if (!keepPanel) showEditor(); }
  else toast(`已打开 ${name}`);
  return true;
}

function bindEvents() {
  document.addEventListener('visibilitychange', syncMachineAudio);
  $('#system').onchange = () => loadSystem($('#system').value);
  $('#play').onclick = () => {
    ensureMachineAudio();
    if (state.running || startPreparation) setRunning(false);
    else cycleStart();
  };
  $('#reset').onclick = reset;
  $('#speed').min = '0';
  $('#speed').step = '5';
  $('#speed').oninput = () => {
    state.speed = Number($('#speed').value);
    $('#speed-value').textContent = state.speed;
    $('#speed').style.setProperty('--fill', `${state.speed / 200 * 100}%`);
    const override = $('#feed-override');
    if (override) override.value = String(state.speed);
    refreshOperate();
  };
  $('#timeline').oninput = () => { state.progress = Number($('#timeline').value) / 1000; state.manual = false; invalidateExecution(); setRunning(false); updateCoordinates(); renderCode(); };
  $('#single-block').onclick = () => {
    if (state.running) { toast('程序运行中不能切换单段'); return; }
    state.single = !state.single;
    $('#single-block').setAttribute('aria-pressed', state.single);
    $('#cnc-single')?.setAttribute('aria-pressed', state.single);
    refreshOperate();
  };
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
  $('#dmu-spindle-view').onclick = () => {
    if (!state.loaded) { toast(state.modelError || 'DMU 75 总装尚未就绪'); return; }
    if (!$('#drawer').open || !$('#drawer').classList.contains('cnc-drawer')) showController();
    if (!state.controllerToolFocus) $('#cnc-tool-view').click();
  };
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
    if (file) {
      try {
        const text = await decodeNcFile(file);
        if (/\.json$/i.test(file.name)) await applyWorkspace(JSON.parse(text));
        else { if (/\.mpf$/i.test(file.name) && !isFiveAxisSystem(state.system)) { $('#system').value = 'five-axis'; await loadSystem('five-axis'); } if (state.loaded) applyFile(file.name, text); }
      } catch (error) { toast(`文件读取失败：${error.message}`); }
    }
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
  const trace = scene?.voxelTrace;
  const start = trace && performance.now();
  const beforeProgress = trace && state.progress;
  const beforeElapsed = trace && state.elapsed;
  const wasRunning = trace && state.running;
  let blockedBy = null;
  const delta = Math.max(0, Math.min((time - lastTime) / 1000, .25));
  lastTime = time;
  if (state.manual && performance.now() - lastMotionTime > 140) scene?.setCuttingActive(false);
  if (state.running && state.points.length > 1) {
    const count = state.points.length - 1;
    let cursor = state.progress * count, budget = delta, iterations = 0, collisionStoppedThisFrame = false;
    const removal = scene?.inspectMaterialRemoval?.();
    const syncMaterial = removal?.voxelMode && !state.dryRun && !state.machineLock && !state.referenceReturn;
    const advanceLimit = syncMaterial
      ? removal.meshPending || removal.gpuPending ? cursor : Math.min(count, removal.cutProgress * count + (removal.gpuAvailable ? 24 : 16))
      : count;
    if (trace && syncMaterial) {
      if (removal.gpuPending) blockedBy = 'request-in-flight';
      else if (removal.meshPending) blockedBy = 'mesh-backlog';
      else if (cursor < count && cursor >= advanceLimit) blockedBy = 'material-window';
    }
    while (budget > 1e-8 && state.running && cursor < advanceLimit && iterations++ < 400) {
      const completed = Math.floor(cursor + 1e-9), nextIndex = Math.min(count, completed + 1);
      const point = state.points[nextIndex], fraction = cursor - completed;
      // 原生材料可能仍在等待事务确认，下一段碰撞必须读取对应切前版本。
      if (syncMaterial && removal.materialBackend && removal.cutProgress * count < completed - 1e-7) {
        if (trace) blockedBy = 'material-version';
        break;
      }
      if (syncMaterial && point.toolChange && cursor > removal.displayedProgress * count + 1e-7) {
        if (trace) blockedBy = 'tool-change-display';
        break;
      }
      const executionState = state.referenceReturn ? true : applyExecutionState(point);
      if (executionState === 'tool-change') { if (trace) blockedBy = 'tool-change'; budget = 0; break; }
      if (executionState === false) { setRunning(false); budget = 0; break; }
      const collision = inspectExecutionSegmentCollision(state.points, completed);
      if (collision && collision.status !== 'clear') {
        // 先提交段首之前的切削，再复核接触候选，避免旧毛坯挡住已加工的孔和槽。
        if (collision.status === 'collision' && syncMaterial && removal.cutProgress * count < completed - 1e-7) {
          if (trace) blockedBy = 'collision-version';
          break;
        }
        cursor = completed;
        state.progress = cursor / count;
        stopForToolStockCollision(completed, collision);
        setRunning(false);
        state.resumeProgress = null;
        collisionStoppedThisFrame = true;
        budget = 0;
        break;
      }
      const multiplier = point.synchronizedSpindle ? (state.spindleOn ? state.spindleOverride / 100 : 0) : point.dwell ? 1
        : point.rapid ? state.rapidOverride / 100 : state.dryRun ? 10 : state.speed / 100;
      if (multiplier === 0) { if (trace) blockedBy = 'spindle-sync'; break; }
      const programmedDuration = Number.isFinite(point.duration) && point.duration > 0 ? point.duration : .03;
      const duration = programmedDuration / multiplier;
      const remaining = (1 - fraction) * duration;
      const used = Math.min(remaining, budget, (advanceLimit - cursor) * duration);
      cursor = Math.min(count, cursor + used / duration); budget -= used; state.elapsed += used;
      if (used + 1e-9 >= remaining) {
        cursor = nextIndex;
        if (!state.machineLock && point.reference) point.reference.forEach(i => { state.referenced[i] = true; });
        if (!state.referenceReturn && point.blockEnd) {
          const block = state.blocks[point.block]?.id === point.block ? state.blocks[point.block] : state.blocks.find(b => b.id === point.block);
          const stop = block?.events?.some(event => event.type === 'stop' && (!event.optional || state.optionalStop));
          if (state.single || stop) { state.progress = cursor / count; setRunning(false); }
        }
      }
    }
    if (!collisionStoppedThisFrame) state.progress = cursor / count;
    updateCoordinates();
    if (time - lastCodeTime > 130) { renderCode(); lastCodeTime = time; }
    if (state.progress >= 1) {
      const material = syncMaterial ? scene.inspectMaterialRemoval() : null;
      if (!material || (!material.pendingSegments && !material.meshPending)) finishExecution();
    }
  } else if (state.running && state.points.length <= 1) finishExecution();
  else if (scene?.voxelMode) {
    const removal = scene.inspectMaterialRemoval();
    if (!state.manual && !state.dryRun && !state.machineLock &&
        (removal.pendingSegments || removal.meshPending || Math.abs(removal.displayedProgress - removal.targetProgress) > 1e-9 ||
          state.displayedVoxelProgress !== removal.displayedProgress)) {
      updateCoordinates();
    }
    else if (removal.meshPending) scene.rebuildVoxelStock({ budget: scene.voxelMeshBudget, timeBudgetMs: scene.voxelMeshBudgetMs });
    if (removal.displayedRemovedVoxels !== scene.voxelDisplayedRemoved) renderCode();
  }
  syncMachineAudio();
  if ($('#machine-model')) updateModelControls();
  if (trace) {
    const advanced = state.progress > beforeProgress;
    trace.add('frame-clock', start, { ...scene.voxelGpu?.run?.traceCommit, rafTimeMs: time,
      pendingJobId: scene.voxelGpu?.run?.tracePending?.jobId ?? null,
      availableTickMs: delta * 1000, consumedTickMs: (state.elapsed - beforeElapsed) * 1000,
      beforeProgress, progress: state.progress, wasRunning, running: state.running, blockedBy,
      disposition: advanced ? 'advance' : blockedBy ? 'blocked' : wasRunning ? 'no-work' : 'idle' });
  }
}

function finishExecution() {
  scene?.flushMaterialRemoval?.();
  const preservePreview = state.referenceReturn && isFiveAxisSystem(state.system);
  const position = [...(state.points.at(-1)?.p || state.manualPosition)];
  state.manualRotary = { ...(state.points.at(-1)?.rotary || currentRotaryPosition()) };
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
    state.referenceReturn = false; invalidateExecution(); scene.setPath(state.points, { preserveMaterial: true, preservePreview });
  }
  setRunning(false); updateCoordinates(); renderCode();
}

icons();
try {
  scene = new MachineScene($('#scene'));
  scene.voxelTrace = createNativeVoxelTrace(window.location.search);
  scene.modelSwitchGuard = () => !modelMotionBusy();
  scene.modelSwitchBlockedReason = modelBusyReason;
  scene.renderer.shadowMap.enabled = settings.shadows;
  bindEvents();
  loadSystem('mill');
  scene.onFrame = animate;
  window.addEventListener('pagehide', () => scene.cancelVoxelGpuBatch({ retire: true }));
  // 本地自动化读取公开的界面状态，验证交互结果。
  window.studio = { state, scene, applyFile, loadSystem, switchMachineModel, modelMotionBusy,
    applyWorkspace, exportWorkspace, getMachineModels: () => modelsForSystem(state.system), getAudio: () => machineAudio };
} catch (error) {
  $('#loading-indicator').textContent = '三维视图初始化失败，请检查显卡或使用桌面启动入口。';
  console.error(error);
}
