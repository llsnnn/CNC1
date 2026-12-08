// 日期：2026-11-21；执行者：Codex。验证本地 NC 文件的 UTF-8/GB18030 读取。
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeNcBuffer } from '../nc-encoding.js';

test('带 UTF-8 BOM 的 NC 文件正常读取并移除 BOM', () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('MSG("准备")')]);
  assert.equal(decodeNcBuffer(bytes), 'MSG("准备")');
});

test('UTF-8 无 BOM 的中文 MPF 正常读取', () => {
  assert.equal(decodeNcBuffer(new TextEncoder().encode('N10 MSG("换刀")').buffer), 'N10 MSG("换刀")');
});

test('GB18030 编码的中文 MPF 自动回退解码', () => {
  const bytes = Uint8Array.from([0x4e, 0x31, 0x30, 0x20, 0x4d, 0x53, 0x47, 0x28, 0x22, 0xbb, 0xbb, 0xb5, 0xb6, 0x22, 0x29]);
  assert.equal(decodeNcBuffer(bytes.buffer), 'N10 MSG("换刀")');
});
