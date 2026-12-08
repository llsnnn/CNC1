// 日期：2026-11-21。执行者：Codex。仅供自动化测试，合成程序不得下发机床。
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const sourceUrl = new URL('demo/NX2212版本玉兔呈祥摆件-NC.mpf', root);
const workspaceUrl = new URL('demo/DMU75_RABBIT_SIM.bo-cnc.json', root);
const expectedSourceHash = '5fb9ed4a345e53124772c9238cf0b269b6b70a1834787251e5b47aa47cb1d61f';

function sourceLine(lines, number) {
  const match = lines.find(line => new RegExp(`^N${number}\\b`).test(line));
  if (!match) throw new Error(`原始程序中找不到 N${number}`);
  return match;
}

export async function loadRabbitNativeFixture() {
  const [bytes, workspaceBytes] = await Promise.all([readFile(sourceUrl), readFile(workspaceUrl)]);
  const source = new TextDecoder('gbk').decode(bytes);
  const lines = source.split(/\r?\n/);
  const contourStart = lines.findIndex(line => /^N31020\b/.test(line));
  const contourEnd = lines.findIndex(line => /^N32320\b/.test(line));
  if (contourStart < 0 || contourEnd <= contourStart) throw new Error('原始 CUT3DC 测试轮廓边界无效');

  const prefix = [
    '%_N_RABBIT_NATIVE_TEST_MPF',
    '; TEST-ONLY: 合成循环与设置前缀，不得用于机床加工。',
    'G17 G90 G94 G40 G710 G54',
    'DEF REAL _camtolerance',
    '_camtolerance=0.020000',
    'TRAFOOF',
    'T="点钻-6"',
    'M6',
    'TRAORI ORIWKS ORIAXES',
    'G0 A0 C0',
    'G0 X-11.285 Y9.195 Z49. S1500 D1 M3',
    'F200.',
    sourceLine(lines, 510),
    sourceLine(lines, 520),
    sourceLine(lines, 530),
    'TRAFOOF',
    'G40',
    'T="D6精铣刀"',
    'M6',
    'CYCLE832(_camtolerance,0,1)',
    'TRAORI',
    'G54',
    'ORIWKS',
    'ORIAXES',
    'G0 A0.0 C0.0',
    'G0 X53.8418 Y.21456 Z10. S6000 D6 M3',
    'Z0.0',
  ].join('\n');
  const workspace = JSON.parse(workspaceBytes.toString('utf8'));
  const toolTable = structuredClone(workspace.controller.tools);
  const contourTool = toolTable[9];
  if (!contourTool || contourTool.radius !== 3) throw new Error('测试工作区没有有效的 D6 刀具几何');
  toolTable[9] = {
    ...contourTool,
    edges: {
      ...contourTool.edges,
      6: { radius: contourTool.radius, length: contourTool.length || 0, radiusWear: 0, lengthWear: 0 },
    },
  };
  const programLines = `${prefix}\n${lines.slice(contourStart, contourEnd + 1).join('\n')}\nM30`.split('\n');
  return {
    sourcePath: fileURLToPath(sourceUrl),
    source,
    sourceHash: createHash('sha256').update(bytes).digest('hex'),
    expectedSourceHash,
    sourceLineCount: lines.at(-1) === '' ? lines.length - 1 : lines.length,
    toolTable,
    program: programLines.join('\n'),
    contour: lines.slice(contourStart, contourEnd + 1),
    cycleLineIndex: programLines.findIndex(line => line.startsWith('N520 ')),
    contourStartLineIndex: programLines.findIndex(line => line.startsWith('N31030 ')),
    contourEndLineIndex: programLines.findIndex(line => line.startsWith('N32320 ')),
  };
}
