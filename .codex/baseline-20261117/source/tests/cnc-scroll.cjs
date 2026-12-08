// 日期：2026-11-12；执行者：Codex。验证 CNC 面板真实滚轮滚动时的画布稳定性。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8765/';

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1536, height: 960 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    await page.locator('[data-page=cnc]').click();
    await page.waitForFunction(() => document.querySelector('#drawer')?.open);
    const initial = await page.evaluate(() => {
      const scene = studio.scene;
      const canvas = scene.renderer.domElement;
      const drawer = document.querySelector('#drawer-body');
      const rect = canvas.getBoundingClientRect();
      const state = { resize: 0, resets: 0 };
      window.__cncScrollState = state;
      const originalResize = scene.resize.bind(scene);
      scene.resize = () => { state.resize++; return originalResize(); };
      new MutationObserver(records => { state.resets += records.length; }).observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });
      // 固定机床画面，隔离滚动合成与真实机床动画。
      scene.animateMachine = () => {};
      scene.renderer.setAnimationLoop(null);
      scene.controls.enabled = false;
      scene.renderer.render(scene.scene, scene.camera);
      state.resize = 0;
      state.resets = 0;
      const gl = scene.renderer.getContext();
      return { scrollHeight: drawer.scrollHeight, clientHeight: drawer.clientHeight, scroll: drawer.scrollTop,
        canvas: [rect.x, rect.y, rect.width, rect.height, canvas.width, canvas.height], state,
        contextLost: gl.isContextLost() };
    });
    assert.ok(initial.scrollHeight > initial.clientHeight, 'CNC 正文没有滚动区域');
    assert.equal(initial.contextLost, false);
    const box = await page.locator('#drawer-body').boundingBox();
    const frames = [];
    for (let index = 0; index < 80; index++) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * .7);
      await page.mouse.wheel(0, index % 2 ? -420 : 420);
      await page.waitForTimeout(12);
      frames.push(await page.evaluate(() => {
        const scene = studio.scene, canvas = scene.renderer.domElement, gl = scene.renderer.getContext();
        const drawer = document.querySelector('#drawer-body'), rect = canvas.getBoundingClientRect();
        const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
        gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let hash = 2166136261;
        for (let offset = 0; offset < pixels.length; offset += 4096) hash = Math.imul(hash ^ pixels[offset], 16777619);
        return { scroll: drawer.scrollTop, canvas: [rect.x, rect.y, rect.width, rect.height, canvas.width, canvas.height],
          hash: (hash >>> 0).toString(16), resets: window.__cncScrollState.resets,
          contextLost: gl.isContextLost() };
      }));
    }
    const scrollValues = new Set(frames.map(frame => frame.scroll));
    const canvasValues = new Set(frames.map(frame => JSON.stringify(frame.canvas)));
    const hashes = new Set(frames.map(frame => frame.hash));
    assert.ok(scrollValues.size >= 2, '滚轮没有改变 CNC 正文 scrollTop');
    assert.equal(canvasValues.size, 1, '面板滚动改变了机床画布布局或尺寸');
    assert.equal(hashes.size, 1, '静止机床 WebGL 画面在滚动期间变化');
    assert.ok(frames.every(frame => frame.resets === 0 && !frame.contextLost), '滚动触发画布重置或上下文丢失');
    assert.deepEqual(errors, []);
    const report = { date: '2026-11-12', executor: 'Codex', runtime: 'Edge SwiftShader', input: 'Playwright mouse.wheel',
      pass: true, samples: frames.length, scrollPositions: scrollValues.size, canvasLayouts: canvasValues.size,
      webglFrames: hashes.size, maxResets: Math.max(...frames.map(frame => frame.resets)), contextLosses: frames.filter(frame => frame.contextLost).length, errors };
    fs.writeFileSync(path.join(root, 'data/cnc-scroll-browser-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`PASS CNC真实滚轮滚动 80 帧；scroll位置 ${scrollValues.size} 种；画布 ${canvasValues.size} 种；WebGL画面 ${hashes.size} 种`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
