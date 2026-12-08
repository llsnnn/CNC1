// 日期：2026-11-16；执行者：Codex。验证工作台运行边界，不启动外部仿真进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('桌面入口只托管本地页面', () => {
  const source = readFileSync(resolve(root, 'desktop.py'), 'utf8');
  assert.doesNotMatch(source, /(?:subprocess|Popen|startfile|QProcess|CreateProcess|ShellExecute|OpenProcess|FindWindow|os\.system)/i);
});

test('浏览器入口没有外部进程启动依赖', () => {
  const source = readFileSync(resolve(root, 'app.js'), 'utf8');
  assert.doesNotMatch(source, /(?:child_process|subprocess|Popen|startfile|QProcess|CreateProcess|ShellExecute|OpenProcess|FindWindow|os\.system)/i);
});
