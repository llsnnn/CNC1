// 日期：2026-11-11；执行者：Codex。回归二级菜单打开/关闭时的 WebGL 合成与图标重绘。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8765/';
const menus = ['cnc', 'project', 'program', 'tools', 'settings', 'view'];
const selector = menu => menu === 'view' ? '#view-menu' : `[data-page=${menu}]`;
const results = [];

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });

  try {
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    // 保持生产帧循环运行，静止时应停止GPU绘制；不再冻结动画来证明画面稳定。
    await page.waitForTimeout(1200);
    const idle = await page.evaluate(async () => {
      const before = studio.scene.renderer.info.render.frame;
      await new Promise(resolve => setTimeout(resolve, 350));
      return { before, after: studio.scene.renderer.info.render.frame, pending: studio.scene.renderPending };
    });
    assert.equal(idle.after, idle.before, '静止场景仍持续提交GPU绘制');
    // 监听画布原生事件；Playwright 不提供名为 webgl 的页面事件。
    await page.evaluate(() => {
      window.__flickerContextLosses = [];
      studio.scene.renderer.domElement.addEventListener('webglcontextlost', () => window.__flickerContextLosses.push(performance.now()));
    });

    // 先初始化各个菜单页面动态创建的图标，再测重复开关是否持续改变 DOM。
    for (const menu of menus) {
      await page.locator(selector(menu)).click();
      await page.waitForFunction(() => document.querySelector('#drawer').open);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#drawer').open);
    }

    const initial = await page.evaluate(() => {
      window.__flickerRegressionRenderer = studio.scene.renderer;
      window.__flickerRegressionIcons = [...document.querySelectorAll('.topbar svg, .scene-controls svg, .bottom-meta svg')];
      const gl = studio.scene.renderer.getContext();
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        gpu: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        svgCount: document.querySelectorAll('svg').length,
        unconvertedIcons: document.querySelectorAll('[data-lucide]:not(svg)').length,
        canvasSize: [studio.scene.renderer.domElement.width, studio.scene.renderer.domElement.height],
        canvasRect: studio.scene.renderer.domElement.getBoundingClientRect().toJSON(),
        drawerFilter: getComputedStyle(document.querySelector('#drawer')).backdropFilter,
        backdropFilter: getComputedStyle(document.querySelector('#drawer'), '::backdrop').backdropFilter,
        panelFilter: getComputedStyle(document.querySelector('.panel')).backdropFilter,
        contextLost: studio.scene.renderer.getContext().isContextLost(),
        zLabelBackground: getComputedStyle(document.querySelector('.label-z>span')).backgroundColor,
      };
    });

    await page.locator('[data-page=cnc]').click();
    await page.waitForFunction(() => document.querySelector('#drawer').open);
    fs.mkdirSync(path.join(root, 'screenshots'), { recursive: true });
    await page.screenshot({ path: path.join(root, 'screenshots/ui-flicker-menu.png') });
    const staticHeader = await page.locator('.drawer-head').screenshot();
    for (let frame = 0; frame < 5; frame++) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(staticHeader.equals(await page.locator('.drawer-head').screenshot()), '静止菜单标题在连续帧中出现像素变化');
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#drawer').open);

    let cycles = 0;
    for (let round = 0; round < 20; round++) {
      for (const menu of menus) {
        await page.locator(selector(menu)).click();
        await page.waitForFunction(() => document.querySelector('#drawer').open);
        if (menu === 'settings') await page.locator('#setting-stock').click();
        if (menu === 'view') await page.locator(`[data-camera-view=${round % 2 ? 'iso' : 'right'}]`).click();
        const opened = await page.evaluate(() => ({
          topLayer: document.querySelector('#drawer').matches(':modal'),
          backgroundInert: document.querySelector('.studio').inert,
          backdropVisible: !document.querySelector('#drawer-backdrop').hidden,
          pending: document.querySelectorAll('[data-lucide]:not(svg)').length,
          iconsConnected: window.__flickerRegressionIcons.every(icon => icon.isConnected),
          rendererSame: window.__flickerRegressionRenderer === studio.scene.renderer,
          canvasSize: [studio.scene.renderer.domElement.width, studio.scene.renderer.domElement.height],
        }));
        assert.equal(opened.pending, 0, `${menu} 存在未转换图标`);
        assert.equal(opened.topLayer, false, `${menu} 重新进入浏览器模态顶层`);
        assert.equal(opened.backgroundInert, menu !== 'cnc', `${menu} 背景交互状态错误`);
        assert.equal(opened.backdropVisible, menu !== 'cnc', `${menu} 遮罩状态错误`);
        assert.equal(opened.iconsConnected, true, `${menu} 替换已有图标节点`);
        assert.equal(opened.rendererSame, true, `${menu} 重建 renderer`);
        if (menu !== 'cnc') assert.deepEqual(opened.canvasSize, initial.canvasSize, `${menu} 打开时画布尺寸变化`);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
        const stableSize = await page.evaluate(() => [studio.scene.renderer.domElement.width, studio.scene.renderer.domElement.height]);
        assert.deepEqual(stableSize, opened.canvasSize, `${menu} 展开期间画布尺寸持续变化`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#drawer').open);
        cycles++;
      }
      if ((round + 1) % 5 === 0) console.log(`PASS Edge 菜单 ${cycles} 次`);
    }

    const final = await page.evaluate(() => ({
      svgCount: document.querySelectorAll('svg').length,
      unconvertedIcons: document.querySelectorAll('[data-lucide]:not(svg)').length,
      rendererSame: window.__flickerRegressionRenderer === studio.scene.renderer,
      canvasSize: [studio.scene.renderer.domElement.width, studio.scene.renderer.domElement.height],
      canvasRect: studio.scene.renderer.domElement.getBoundingClientRect().toJSON(),
      drawerOpen: document.querySelector('#drawer').open,
      persistentIconNodes: window.__flickerRegressionIcons.every(icon => icon.isConnected),
      contextLost: studio.scene.renderer.getContext().isContextLost(),
      contextLosses: window.__flickerContextLosses,
    }));

    assert.equal(final.svgCount, initial.svgCount, '重复打开菜单导致 SVG 数量持续增长');
    assert.equal(final.unconvertedIcons, 0);
    assert.equal(final.rendererSame, true, 'WebGL renderer 被重复创建');
    assert.deepEqual(final.canvasSize, initial.canvasSize, '打开菜单改变了 WebGL 画布尺寸');
    assert.deepEqual(final.canvasRect, initial.canvasRect, '打开菜单改变了 WebGL 画布布局');
    assert.equal(final.drawerOpen, false);
    assert.equal(final.persistentIconNodes, true, '打开二级菜单替换了已有的导航/工作区图标节点');
    assert.equal(final.contextLost, false);
    assert.equal(initial.contextLost, false);
    assert.equal(errors.length, 0, `浏览器错误：${errors.join(' | ')}`);
    assert.equal(final.contextLosses.length, 0, '发生 WebGL 上下文丢失');
    assert.equal(initial.drawerFilter, 'none');
    assert.equal(initial.backdropFilter, 'none');
    assert.equal(initial.panelFilter, 'none');
    assert.equal(initial.zLabelBackground, 'rgb(191, 61, 69)', 'Z 轴标记应保留强调色与白字对比');

    results.push({ name: '二级菜单高频开关无画布抖动条件/图标重建/上下文丢失', pass: true });
    const report = {
      date: new Date().toISOString(), executor: 'Codex', url: page.url(), runtime: 'Edge SwiftShader', pass: true, cycles,
      checks: ['菜单重复开关后 SVG 数量稳定', '已有图标节点未被替换', '所有 Lucide 图标均已转换', 'WebGL renderer 和画布尺寸/布局稳定', '菜单与面板 backdrop-filter 已关闭', '菜单标题连续六帧像素相同', '设置内的工件子菜单可达', '无脚本错误与 WebGL 上下文丢失'],
      initial, final, browserErrors: errors, results,
      idle,
    };
    fs.writeFileSync(path.join(root, 'data/ui-flicker-regression.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`PASS 二级菜单重复开关 ${cycles} 次；SVG ${initial.svgCount}→${final.svgCount}；WebGL renderer、画布和上下文稳定；浏览器错误 ${errors.length}`);
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
