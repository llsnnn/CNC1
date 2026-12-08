import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Vector3 } from 'three';
import { MachineScene } from '../scene.js';
import { SparseVoxelStock } from '../sparse-voxel.js';
import { CUSTOM_STOCK_SHAPE, parseCustomStockStl } from '../custom-stock.js';
import { DMG75_SIMULATION_KINEMATICS as kinematics } from '../dmg75-kinematics.js';
import { IMPELLER_STOCK_ASSET, IMPELLER_STOCK_DIMENSIONS } from '../impeller-stock.js';
import { getMachineKinematics, getMachineModel } from '../machine-models.js';
import { interpretSinumerik } from '../sinumerik.js';
import { cavityStockFixture } from '../tests/custom-stock-fixture.mjs';
import { cutVoxelGpu, prepareVoxelGpuBatch } from '../voxel-gpu.js';

const output = process.argv[2] || '.codex/native-hpc/raw/baseline';
const endpoint = process.env.BO_CNC_URL && new URL('/api/voxel-gpu', process.env.BO_CNC_URL).href;
const nativeEndpoint = endpoint && new URL('/api/native-voxel/v1/', endpoint);
const nativeEnabled = process.env.BO_CNC_BENCH_NATIVE === '1';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => readFileSync(new URL(`../${path}`, import.meta.url));
const tool = { shape: 'flat', radius: 4, cuttingLength: 20, physicalLength: 0 };
const shapes = [
  { shape: 'flat', radius: 2, cuttingLength: 5 },
  { shape: 'ball', radius: 2, ballRadius: 2, cuttingLength: 5 },
  { shape: 'bull', radius: 2, cornerRadius: 1, cuttingLength: 5 },
  { shape: 'taper-ball', radius: 2, ballRadius: 2, taperAngle: 20, cuttingLength: 5 },
];
const setup = { width: 96, length: 80, depth: 36, resolution: .5, chunkSize: 16 };

function ncWorkload() {
  const started = performance.now();
  const file = 'demo/FIVE_AXIS_TRANSFORMS.MPF';
  const source = read(file);
  const nc = interpretSinumerik(source.toString('utf8'), {
    start: [0, 0, 0], machineKinematics: kinematics, machineModelId: 'dmg75-sinumerik-5x',
    stockHeight: setup.depth, machineOrigin: kinematics.defaultMachineOrigin(setup.depth),
    tools: { 1: tool }, workOffsets: { 54: [0, 0, 0] },
  });
  assert.equal(nc.issue, null);
  const parsed = performance.now();
  const scene = Object.assign(Object.create(MachineScene.prototype), {
    modelId: 'dmg75-sinumerik-5x', modelAdapter: { workLocal: true },
  });
  const segments = [];
  for (let index = 1; index < nc.points.length; index++) {
    const point = nc.points[index];
    // 原文件的切削位于 TRAORI 工件系，生产代码直接消费 workSegment。
    if (!point.rapid && !point.noCut && point.spindle !== 0) assert.ok(point.workSegment, `NC 点 ${index}`);
    segments.push(...scene.voxelSegments(nc.points, index, 0, 1, tool.radius, 1));
  }
  assert.ok(segments.length > 0);
  const ledger = nc.points.slice(1).map(({ duration, motionSeconds, line, rapid, noCut, spindle, tool: toolNumber }) =>
    ({ duration, motionSeconds, line, rapid, noCut, spindle, tool: toolNumber }));
  return { segments, file, sourceSha256: hash(source), ledger, compiledPoints: nc.points.length,
    physicalSeconds: ledger.reduce((sum, point) => sum + (point.duration || 0), 0),
    parseMs: parsed - started, motionMs: performance.now() - parsed };
}

function t7Workload() {
  const file = 'demo/impeller-toolpaths.json';
  const source = read(file);
  const pathStep = JSON.parse(source).steps.find(({ id }) => id === 'id113080');
  assert.ok(pathStep);
  const geometry = { shape: 'bull', radius: 5, cornerRadius: 2, cuttingLength: 35 };
  const segments = [];
  for (const path of pathStep.paths.filter(path => !path.rapid && path.rpm)) {
    const poses = path.positions.map(([x, y, z], i) => ({ p: [x, y, z + 38.148899254016], axis: path.directions[i] }));
    for (let i = 1; i < poses.length; i++) segments.push([poses[i - 1], poses[i], geometry]);
    if (segments.length >= 576) break;
  }
  assert.ok(segments.length >= 576);
  return { segments: segments.slice(0, 576), file, sourceSha256: hash(source), sourceStep: 'id113080' };
}

function fullT7Workload() {
  const started = performance.now();
  const file = 'demo/DMU75_IMPELLER_FULL_SIM.MPF';
  const workspaceFile = 'demo/DMU75_IMPELLER_FULL_SIM.bo-cnc.json';
  const source = read(file);
  const workspaceBytes = read(workspaceFile);
  const program = source.toString('utf8');
  const workspace = JSON.parse(workspaceBytes.toString('utf8'));
  assert.equal(workspace.program.text, program);
  const model = getMachineModel(workspace.machineModels['five-axis']);
  const machine = getMachineKinematics(model.id);
  const stockHeight = workspace.settings.stock[2];
  const nc = interpretSinumerik(program, {
    start: [0, 0, 50], modal: { a: 0, c: 0, tool: workspace.settings.tool },
    machineKinematics: machine, machineModelId: model.id, tools: workspace.controller.tools,
    workOffsets: workspace.controller.workOffsets, toolTableSize: machine.toolTableSize,
    rotaryAxes: model.definition.axes.filter(axis => axis.type === 'rotary').map(axis => axis.name),
    rotaryLimits: machine.rotaryLimits, stockHeight,
    machineOrigin: workspace.controller.machineOrigin ?? machine.defaultMachineOrigin(stockHeight),
  });
  assert.equal(nc.issue, null);
  assert.ok(nc.blocks.at(-1).events.some(event => event.type === 'end'));
  const parsed = performance.now();
  const sourceStep = 'id113080';
  let step;
  const belongsToStep = program.split(/\r?\n/).map(line => {
    step = /^; WS \d+ (id\d+)\b/.exec(line)?.[1] ?? step;
    return step === sourceStep;
  });
  // TRAFOOF 端点按现有 DMU 逆运动学转为工件系，再交给生产采样器。
  const scene = Object.assign(Object.create(MachineScene.prototype), {
    system: 'five-axis', modelId: model.id, workOrigin: new Vector3(),
    modelAdapter: {
      workLocal(point, rotary) {
        const scale = 2.1;
        const [x, y, z] = machine.partTipFromMachineTip([point.x / scale, -point.z / scale, point.y / scale], rotary, stockHeight);
        return new Vector3(x * scale, z * scale, -y * scale);
      },
    },
  });
  const segments = [], ledger = [];
  for (let index = 1; index < nc.points.length; index++) {
    const point = nc.points[index];
    if (!belongsToStep[point.line]) continue;
    const cutEligible = !point.rapid && !point.noCut && point.spindle !== 0 && !point.dwell &&
      (point.motionSeconds ?? point.duration) > 0;
    const sampled = scene.voxelSegments(nc.points, index, 0, 1, workspace.controller.tools[7].radius, 7);
    assert.equal(sampled.length > 0, cutEligible, `T7 源行 ${point.line + 1} 去料资格`);
    segments.push(...sampled);
    ledger.push({ line: point.line, duration: point.duration, cutEligible });
  }
  const physicalSeconds = ledger.reduce((seconds, point) => seconds + point.duration, 0);
  assert.equal(ledger.length, 3103);
  assert.equal(ledger.filter(point => point.cutEligible).length, 3052);
  assert.ok(Math.abs(physicalSeconds - 161.46625752705842) < 1e-8);
  return { segments, file, sourceSha256: hash(source), sourceStep, workspaceFile, workspaceSha256: hash(workspaceBytes),
    compiledPoints: nc.points.length, physicalSeconds, ledger, sharedPreparationMs: parsed - started,
    sharedMotionMs: performance.now() - parsed };
}

// 记录按 z/y/x 排序，块中 x 最快。初始占用、最终删除掩码共享旧服务的字序。
function basePacket(stock) {
  const recordBytes = 12 + Math.ceil(stock.chunkSize ** 3 / 32) * 4;
  const records = Buffer.alloc(stock.baseChunks.size * recordBytes);
  let offset = 0;
  for (const { cx, cy, cz, data } of stock.baseChunks.values()) {
    records.writeUInt32LE(cx, offset);
    records.writeUInt32LE(cy, offset + 4);
    records.writeUInt32LE(cz, offset + 8);
    for (let bit = 0; bit < data.length; bit++) if (data[bit]) records[offset + 12 + (bit >> 3)] |= 1 << (bit & 7);
    offset += recordBytes;
  }
  return records;
}

function removedPacket(stock) {
  return Buffer.concat(stock.exportState().chunks.map(({ cx, cy, cz, removedMask }) => {
    const key = Buffer.alloc(12);
    [cx, cy, cz].forEach((coord, i) => key.writeUInt32LE(coord, i * 4));
    return Buffer.concat([key, Buffer.from(removedMask, 'base64')]);
  }));
}

async function dispatchNative(path, method, meta, body) {
  const response = await fetch(path, { method, body,
    headers: { 'Content-Type': 'application/octet-stream', 'X-BO-Native': JSON.stringify({ schemaVersion: 1, ...meta }) } });
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${response.ok ? '' : await response.text()}`);
  return response;
}

async function openNative(stock, segments, backend) {
  const stockId = randomUUID();
  const path = new URL(`stocks/${stockId}`, nativeEndpoint);
  const header = Buffer.from(prepareVoxelGpuBatch(stock, segments.slice(0, 1)).body, 0, 48);
  const base = basePacket(stock);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(base.length);
  const response = await dispatchNative(path, 'PUT', { stockId, runId: stockId, backend,
    baseSignature: stock.baseSignature, remaining: String(stock.materialVoxels) }, Buffer.concat([header, size, base]));
  const result = await response.json();
  assert.equal(result.backend, backend);
  return { stockId, backend, path, version: result.version, sequence: 0 };
}

async function measure(options, source, backend, batchSize, save = false) {
  const start = performance.now();
  const workload = source();
  const initialized = performance.now();
  const stock = new SparseVoxelStock(options);
  workload.checkInitial?.(stock);
  const native = backend === 'B2' || backend === 'B3'
    ? await openNative(stock, workload.segments, backend === 'B2' ? 'native-cpu' : 'native-cuda') : null;
  const cutStart = performance.now();
  stock.dirtyChunks.clear();
  const windows = [];
  for (let offset = 0; offset < workload.segments.length; offset += batchSize) {
    const batch = workload.segments.slice(offset, offset + batchSize);
    const before = stock.materialVoxels;
    const batchStart = performance.now();
    if (backend === 'B0') {
      for (const segment of batch) stock.cutSegment(...segment);
      windows.push({ cutMs: performance.now() - batchStart });
    } else {
      const prepared = prepareVoxelGpuBatch(stock, batch);
      assert.ok(prepared, `无法准备冻结批次 ${offset}`);
      const sent = performance.now();
      let masks, receipt;
      if (native) {
        const sequence = String(++native.sequence);
        const response = await dispatchNative(new URL(native.path.href + '/sweep'), 'POST', {
          stockId: native.stockId, runId: native.stockId, jobId: sequence, sequence, stockVersionBefore: native.version,
          programRevision: 'frozen', toolRevision: 'frozen', frameRevision: 'frozen', motionWindowId: sequence,
          tSimStartS: 0, tSimEndS: 0, units: 'mm', frameId: 'stock-local',
        }, prepared.body);
        receipt = JSON.parse(response.headers.get('X-BO-Native'));
        masks = new Uint32Array(await response.arrayBuffer());
        assert.equal(receipt.backend, native.backend);
        assert.equal(receipt.version, String(BigInt(native.version) + 1n));
        native.version = receipt.version;
      } else {
        masks = await cutVoxelGpu(stock, prepared, { endpoint });
      }
      const received = performance.now();
      stock.applyRemovalMasks(masks, prepared);
      if (receipt) assert.equal(String(stock.materialVoxels), receipt.remaining);
      windows.push({ prepareAndEncodeMs: sent - batchStart, httpMs: received - sent,
        commitMs: performance.now() - received, candidates: prepared.candidateVoxels,
        requestBytes: prepared.body.byteLength, responseBytes: masks.byteLength });
    }
    windows.at(-1).removedVoxels = before - stock.materialVoxels;
  }
  const cutEnd = performance.now();
  if (native) {
    const closed = await fetch(native.path, { method: 'DELETE' });
    assert.equal(closed.status, 204);
  }
  const removed = removedPacket(stock);
  const stats = stock.stats();
  assert.ok(stats.removedVoxels > 0);
  workload.checkFinal?.(stock, windows);
  if (save) {
    mkdirSync(save, { recursive: true });
    writeFileSync(join(save, 'base.u32'), basePacket(stock));
    writeFileSync(join(save, 'removed.u32'), removed);
    for (let offset = 0; offset < workload.segments.length; offset += batchSize) {
      const prepared = prepareVoxelGpuBatch(stock, workload.segments.slice(offset, offset + batchSize));
      assert.ok(prepared);
      writeFileSync(join(save, `${String(offset / batchSize).padStart(3, '0')}.pose`), Buffer.from(prepared.body));
    }
    const { segments, ...input } = workload;
    const sourceBytes = JSON.stringify(segments);
    writeFileSync(join(save, 'motion.json'), sourceBytes);
    writeFileSync(join(save, 'input.json'), JSON.stringify({ ...input, options, stats, baseSignature: stock.baseSignature,
      motionSha256: hash(sourceBytes), baseSha256: hash(basePacket(stock)), removedSha256: hash(removed), batchSize }, null, 2));
  }
  return { initializationMs: cutStart - initialized, computeMs: cutEnd - cutStart, headlessMs: cutEnd - start,
    physicalSeconds: workload.physicalSeconds, parseMs: workload.parseMs, motionMs: workload.motionMs,
    sharedPreparationMs: workload.sharedPreparationMs, sharedMotionMs: workload.sharedMotionMs,
    removedSha256: hash(removed), ...stats, windows };
}

const t7 = t7Workload();
const meshBytes = read(IMPELLER_STOCK_ASSET);
const mesh = JSON.parse(meshBytes);
const [width, length, depth] = IMPELLER_STOCK_DIMENSIONS;
let workloads = [
  ...shapes.map(geometry => [geometry.shape, { width: 20, length: 12, depth: 6, resolution: .25, chunkSize: 8 },
    () => ({ segments: [[[-5, 0, -3], [5, 0, -3], geometry]] }), 1]),
  ['rotating', { width: 44, length: 39, depth: 36.1, resolution: .7, chunkSize: 32, shape: 'cylinder' }, () => ({
    segments: [[{ p: [-12, -10, -31], axis: [0, 0, 1] }, { p: [8, 10, -20], axis: [1, 0, 0] },
      { shape: 'bull', radius: 4, cornerRadius: 1.7, cuttingLength: 32 }]],
  }), 1],
  ['nc-transforms', setup, ncWorkload, 24],
  ['t7-05', { width, length, depth, shape: 'impeller-preform', mesh, resolution: .5 },
    () => ({ ...t7, asset: IMPELLER_STOCK_ASSET, assetSha256: hash(meshBytes) }), 96],
];
if (process.env.BO_CNC_BENCH_EXPANDED === '1') {
  // 同一原始预成形毛坯运行整个 T7 工步。只做该工步的隔离材料对照，无前序工步历史。
  const completeT7 = fullT7Workload();
  const cavityBytes = cavityStockFixture(true);
  const cavity = parseCustomStockStl(cavityBytes, '封闭空腔.stl');
  const cavityTool = { shape: 'flat', radius: 1, cuttingLength: 5 };
  const opening = [[0, 0, 0], [0, 0, -4], cavityTool];
  workloads = [
    ['stl-cavity', { width: 20, length: 20, depth: 12, chunkSize: 8, resolution: .5, shape: CUSTOM_STOCK_SHAPE, mesh: cavity },
      () => ({ segments: [opening, opening, [[0, 0, -4], [1, 1, -5], { ...cavityTool, cuttingLength: 1 }]],
        fixture: 'tests/custom-stock-fixture.mjs#cavityStockFixture', sourceSha256: hash(Buffer.from(cavityBytes)),
        checkInitial(stock) {
          assert.equal(stock.materialVoxels * .5 ** 3, 20 * 20 * 12 - 10 * 10 * 6);
          assert.ok(stock.isSolidAt([0, 0, -1]) && !stock.isSolidAt([0, 0, -6]));
        },
        checkFinal(stock, windows) {
          assert.ok(!stock.isSolidAt([0, 0, -1]) && !stock.isSolidAt([0, 0, -6]));
          assert.ok(stock.isSolidAt([0, 0, -10]) && stock.isSolidAt([2, 0, -1]));
          assert.ok(windows[0].removedVoxels > 0);
          assert.deepEqual(windows.slice(1).map(window => window.removedVoxels), [0, 0]);
        },
      }), 1],
    ['t7-full-nc-step', { width, length, depth, shape: 'impeller-preform', mesh, resolution: .5 },
      () => ({ ...completeT7, asset: IMPELLER_STOCK_ASSET, assetSha256: hash(meshBytes) }), 96],
  ];
}
mkdirSync(output, { recursive: true });
const status = endpoint ? await (await fetch(endpoint)).json() : null;
if (endpoint) assert.equal(status.available, true, JSON.stringify(status));
let nativeStatus = null;
if (nativeEnabled) {
  assert.ok(nativeEndpoint, '需要实际服务地址');
  nativeStatus = await (await fetch(new URL('capabilities', nativeEndpoint))).json();
  assert.ok(nativeStatus.cpu && nativeStatus.cuda, JSON.stringify(nativeStatus));
}
const results = { schemaVersion: 1, device: status, nativeDevice: nativeStatus, repetitions: 6, workloads: [] };
for (const [id, options, workload, batch] of workloads) {
  const result = { id, B0: [], B1: [], B2: [], B3: [] };
  const destination = join(output, id);
  // 每个后端一轮首测及五轮热测，同一时段交替运行。
  for (let run = 0; run < results.repetitions; run++) {
    result.B0.push(await measure(options, workload, 'B0', batch, run === 0 && destination));
    if (endpoint) result.B1.push(await measure(options, workload, 'B1', batch));
    if (nativeEnabled) {
      result.B2.push(await measure(options, workload, 'B2', batch));
      result.B3.push(await measure(options, workload, 'B3', batch));
    }
  }
  for (const value of [...result.B0, ...result.B1, ...result.B2, ...result.B3]) {
    assert.equal(value.removedSha256, result.B0[0].removedSha256, id);
    assert.equal(value.removedVoxels, result.B0[0].removedVoxels, id);
  }
  results.workloads.push(result);
  console.log(`${id}: ${result.B0[0].removedVoxels} voxels, ${result.B0[0].removedSha256}`);
  writeFileSync(join(output, 'measurements.json'), JSON.stringify(results, null, 2));
}
