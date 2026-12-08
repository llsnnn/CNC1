import { VoxelGpuHttpError, writeVoxelGridHeader } from './voxel-gpu.js';

const ENDPOINT = '/api/native-voxel/v1';
const META = 'X-BO-Native';
const FORMAT = 'application/octet-stream';
const GRID_BYTES = 48;
const MAX_TRACE_SPANS = 32_768;

export function createNativeVoxelTrace(search) {
  if (new URLSearchParams(search).get('hpcTrace') !== '1') return null;
  const spans = [];
  let dropped = 0;
  return {
    begin() { spans.length = 0; dropped = 0; this.add('capture-start', performance.now()); },
    add(stage, startMs, fields, endMs = performance.now()) {
      if (spans.length < MAX_TRACE_SPANS) spans.push({ stage, startMs, endMs, ...fields });
      else dropped++;
    },
    snapshot() { return { schemaVersion: 1, clock: 'browser.performance.now', timeOriginMs: performance.timeOrigin,
      maxSpans: MAX_TRACE_SPANS, dropped, spans: spans.slice() }; },
  };
}

export function selectNativeVoxelBackend(search) {
  const value = new URLSearchParams(search).get('voxelBackend');
  return value === 'native-cpu' || value === 'native-cuda' ? value : null;
}

export async function probeNativeVoxel(backend) {
  try {
    const response = await fetch(`${ENDPOINT}/capabilities`, { cache: 'no-store' });
    if (!response.ok) throw new VoxelGpuHttpError(response);
    const result = await response.json();
    const available = result.schemaVersion === 1 && (backend === 'native-cuda' ? result.cuda === true : result.cpu === true);
    return { available, device: backend === 'native-cuda' ? result.device : null,
      reason: available ? null : result.reason || `${backend} 计算服务不可用` };
  } catch (error) {
    return { available: false, reason: error.message };
  }
}

function count(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(value)) throw new Error('原生材料计数格式异常');
  const result = BigInt(value);
  if (result > 18446744073709551615n) throw new Error('原生材料计数超出 uint64');
  return result;
}

function packStock(stock) {
  const base = [...stock.baseChunks.values()];
  const wordCount = stock.chunkSize ** 3 / 32;
  const recordBytes = (3 + wordCount) * 4;
  const baseBytes = base.length * recordBytes;
  const changed = base.filter(chunk => stock.chunks.get(`${chunk.cx},${chunk.cy},${chunk.cz}`)?.data !== chunk.data);
  const buffer = new ArrayBuffer(GRID_BYTES + 4 + baseBytes + changed.length * recordBytes);
  const output = writeVoxelGridHeader(stock, buffer);
  output.setUint32(GRID_BYTES, baseBytes, true);
  function writeRecord(offset, chunk, current) {
    [chunk.cx, chunk.cy, chunk.cz].forEach((part, index) => output.setUint32(offset + index * 4, part, true));
    for (let word = 0; word < wordCount; word++) {
      const start = word * 32;
      let mask = 0;
      for (let bit = 0; bit < 32; bit++) {
        const index = start + bit;
        if (chunk.data[index] && !current?.[index]) mask |= 1 << bit;
      }
      output.setUint32(offset + (3 + word) * 4, mask, true);
    }
  }
  let offset = GRID_BYTES + 4;
  for (const chunk of base) {
    writeRecord(offset, chunk, null);
    offset += recordBytes;
  }
  for (const chunk of changed) {
    // 只有实际删除位才写入恢复记录，避免写入仅发生复制的等价块。
    const current = stock.chunks.get(`${chunk.cx},${chunk.cy},${chunk.cz}`);
    if (current?.solid === chunk.solid) continue;
    writeRecord(offset, chunk, current?.data);
    offset += recordBytes;
  }
  return offset === buffer.byteLength ? buffer : buffer.slice(0, offset);
}

export function validateNativeVoxelDelta(stock, masks, removed, remaining) {
  const stride = 3 + stock.chunkSize ** 3 / 32;
  if (masks.length % stride || remaining !== BigInt(stock.materialVoxels) - removed) {
    throw new Error('原生材料差量长度或剩余计数与已确认镜像不一致');
  }
  const seen = new Set();
  let valid = 0;
  for (let row = 0; row < masks.length; row += stride) {
    const key = `${masks[row]},${masks[row + 1]},${masks[row + 2]}`;
    const chunk = stock.chunks.get(key);
    if (!chunk || seen.has(key)) throw new Error('原生材料差量含不存在或重复的块');
    seen.add(key);
    const before = valid;
    for (let word = 3; word < stride; word++) {
      let bits = masks[row + word];
      while (bits) {
        const index = (word - 3) * 32 + 31 - Math.clz32(bits & -bits);
        bits &= bits - 1;
        if (!chunk.data[index]) throw new Error('原生材料差量与切前镜像不一致');
        valid++;
      }
    }
    if (before === valid) throw new Error('原生材料差量含空记录');
  }
  if (BigInt(valid) !== removed) throw new Error('原生材料差量计数与位图不一致');
}

export function newNativeVoxelRun(backend) {
  const stockId = crypto.randomUUID();
  return { stockId, runId: crypto.randomUUID(), url: `${ENDPOINT}/stocks/${stockId}`, backend,
    version: null, sequence: 0n, initializing: null, retired: false };
}

export function retireNativeVoxelRun(run) {
  if (!run || run.retired) return;
  run.retired = true;
  // 初始化可能已经到达服务，等其落定再释放这一身份，避免 DELETE 先于 PUT。
  void Promise.resolve(run.initializing).catch(() => {}).then(() => fetch(run.url, { method: 'DELETE', keepalive: true })).catch(() => {});
}

function send(url, method, metadata, body, signal, request) {
  const headers = { 'Content-Type': FORMAT, [META]: JSON.stringify(metadata) };
  if (request) {
    headers['X-BO-HPC-Trace'] = '1';
    request.requestBytes = body.byteLength;
    request.fetchStartMs = performance.now();
  }
  return fetch(url, { method, headers, body, signal });
}

function markHeaders(request, response) {
  if (!request) return;
  request.headersMs = performance.now();
  request.status = response.status;
  request.serverTiming = response.headers.get('Server-Timing');
}

export async function cutNativeVoxel(stock, run, batch, window, signal, trace, encoded) {
  const { stockId, runId, backend } = run;
  const tracingIds = trace && { stockId, runId, backend };
  if (run.version === null) {
    const remaining = String(stock.materialVoxels);
    const packStart = trace && performance.now();
    const packet = packStock(stock);
    trace?.add('encode-stock', packStart, { ...tracingIds, requestBytes: packet.byteLength });
    run.initializing = (async () => {
      const request = trace && { ...tracingIds, method: 'PUT' };
      const start = trace && performance.now();
      try {
        const response = await send(run.url, 'PUT', { schemaVersion: 1, stockId, runId, backend,
          baseSignature: stock.baseSignature, remaining }, packet, signal, request);
        markHeaders(request, response);
        if (!response.ok) throw new VoxelGpuHttpError(response);
        const result = await response.json();
        if (request) {
          request.bodyEndMs = performance.now();
          request.responseBytes = Number(response.headers.get('content-length'));
        }
        if (result.stockId !== stockId || result.runId !== runId || result.backend !== backend ||
            count(result.remaining) !== count(remaining)) throw new Error('原生材料初始化结果与镜像不一致');
        run.version = String(count(result.version));
        if (request) request.version = run.version;
      } finally { trace?.add('request', start, request); }
    })();
    try { await run.initializing; }
    finally { run.initializing = null; }
  }
  if (run.retired || signal.aborted) throw new DOMException('切削任务已取消', 'AbortError');
  const sequence = String(run.sequence + 1n);
  const jobId = crypto.randomUUID();
  const stockVersionBefore = run.version;
  const meta = { schemaVersion: 1, jobId, runId, sequence, stockId, stockVersionBefore, ...window,
    units: 'mm', frameId: 'stock-local' };
  const traceKey = trace && { ...tracingIds, jobId, sequence, stockVersionBefore };
  const request = trace && { ...traceKey, method: 'POST', motionWindowId: meta.motionWindowId,
    tSimStartS: meta.tSimStartS, tSimEndS: meta.tSimEndS };
  if (trace) run.tracePending = traceKey;
  const start = trace && performance.now();
  if (encoded) {
    trace.add('encode-poses', encoded.startMs, { ...traceKey, requestBytes: batch.body.byteLength,
      candidateVoxels: batch.candidateVoxels, poseSamples: batch.cutSamples }, encoded.endMs);
    trace.add('await-submit', encoded.endMs, traceKey, start);
  }
  try {
    const response = await send(`${run.url}/sweep`, 'POST', meta, batch.body, signal, request);
    markHeaders(request, response);
    if (!response.ok) throw new VoxelGpuHttpError(response);
    if (!response.headers.get('content-type')?.startsWith(FORMAT)) throw new Error('原生材料响应格式异常');
    const result = JSON.parse(response.headers.get(META) || 'null');
    if (!result || result.jobId !== jobId || result.runId !== runId || result.sequence !== sequence || result.stockId !== stockId ||
        result.stockVersionBefore !== stockVersionBefore || result.backend !== backend || count(result.version) !== count(stockVersionBefore) + 1n) {
      throw new Error('原生材料响应身份或版本不一致');
    }
    const body = await response.arrayBuffer();
    if (request) {
      request.bodyEndMs = performance.now();
      request.responseBytes = body.byteLength;
      request.version = result.version;
      request.removed = result.removed;
      request.remaining = result.remaining;
    }
    if (body.byteLength % 4) throw new Error('原生材料响应位图格式异常');
    return { masks: new Uint32Array(body), version: result.version, sequence: count(sequence),
      removed: count(result.removed), remaining: count(result.remaining),
      ...(traceKey && { traceKey: { ...traceKey, version: result.version } }) };
  } finally {
    trace?.add('request', start, request);
    if (trace) run.tracePending = null;
  }
}
