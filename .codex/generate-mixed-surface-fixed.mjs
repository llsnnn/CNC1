import fs from 'node:fs';

const sourcePath = new URL('../demo/DMU75_MIXED_SURFACE_SIM.MPF', import.meta.url);
const targetPath = new URL('../demo/DMU75_MIXED_SURFACE_SIM_FIXED.MPF', import.meta.url);
const source = fs.readFileSync(sourcePath, 'utf8');
const lines = source.split(/\r?\n/);

// 这些行是原程序中“退刀点 -> 下一刀路起点”的长距离过渡，按原坐标和刀轴方向改为 G0。
const transitionPairs = [[2037, 2038], [8049, 8050], [10053, 10054], [20073, 20074], [22077, 22078], [24081, 24082], [26085, 26086]];
const changed = [];
for (const [from, to] of transitionPairs) {
  for (const lineNumber of [from, to]) {
    const index = lineNumber - 1;
    if (!/^\s*G1\b/i.test(lines[index])) throw new Error(`源文件第 ${lineNumber} 行不是 G1：${lines[index]}`);
    lines[index] = lines[index].replace(/^\s*G1\b/i, 'G0');
    changed.push(lineNumber);
  }
}

const header = [
  '; DMU75_MIXED_SURFACE_SIM_FIXED.MPF',
  '; 修正版：将原刀路中的长距离退刀/换层过渡改为 G0，保留原加工端点和刀轴向量。',
  '; 仅用于仿真验证；真实机床使用前仍须复核 TCP、软限位、夹具/刀柄净空和进给参数。',
  `; 原文件：DMU75_MIXED_SURFACE_SIM.MPF；转换源行：${changed.join(', ')}`,
];
lines[0] = '; DMU75_MIXED_SURFACE_SIM_FIXED.MPF';
lines.splice(1, 0, ...header.slice(1));
fs.writeFileSync(targetPath, lines.join('\n'), 'utf8');
console.log(JSON.stringify({ target: targetPath.pathname, changed, initialApproachPreserved: true, lines: lines.length }, null, 2));
