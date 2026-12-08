// 日期：2026-11-21。执行者：Codex。验证原生钻削循环在 840D 面板中的执行联动。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { referenceAxes } = require('./operate-actions.cjs');

const root = path.resolve(__dirname, '..');
const url = process.env.BO_CNC_URL || 'http://127.0.0.1:8878/';
const reportPath = path.join(root, '.codex', 'sinumerik-native-report.json');
const program = `%_N_NATIVE_CYCLES_MPF
G17 G90 G94 G710 G54
G0 X0 Y0 Z20 A0 C0
S600 M3
F200
CYCLE84(2.,0.,2.,-6.,,1.,5.,,1.,,600.,0.,,0.)
X0 Y0
M0
S600 M3
CYCLE82(2.,0.,2.,-5.,,1.)
X10 Y0
M0
CYCLE83(2.,0.,2.,-8.,,,2.,0.,1.,,1.,1.,,0.)
X20 Y0
M30`;
const workspace = {
  format: 'bo-cnc-workspace', version: 4, system: 'five-axis',
  program: { name: 'NATIVE_CYCLES.MPF', text: program },
  settings: { stock: [80, 60, 36], stockShape: 'box', voxelResolutionMm: 1, shadows: false },
  controller: { setupTool: 1, workOffsets: { 54: [0, 0, 0] }, tools: {
    1: { name: '循环回归刀具', shape: 'flat', radius: 3, cuttingLength: 20, physicalLength: 0 },
  } },
};

(async () => {
  const report = { date: new Date().toISOString(), executor: 'Codex', url, errors: [], passed: false };
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    await page.goto(url);
    await page.waitForFunction(() => window.studio?.state.loaded);
    const loaded = await page.evaluate(value => studio.applyWorkspace(value), workspace);
    assert.equal(loaded.loaded, true, JSON.stringify(loaded));
    await page.waitForFunction(() => studio.state.loaded && studio.scene.voxelBaselineReady);
    report.preview = await page.evaluate(() => {
      const { state } = studio;
      const sync = state.points.filter(point => point.synchronizedSpindle);
      const drilled = state.points.filter(point => point.line === 9 && !point.rapid && !point.dwell);
      const tapped = state.points.filter(point => point.line === 5 && point.synchronizedSpindle);
      const pecked = state.points.filter(point => point.line === 12 && !point.rapid && !point.dwell);
      return {
        system: state.system, issue: state.issue, lines: state.text.split(/\r?\n/).length,
        syncCount: sync.length, tap: tapped.map(point => ({ z: point.p[2], feed: point.feed, spindle: point.spindle, rpm: point.rpm, noCut: point.noCut })),
        spot: drilled.map(point => ({ z: point.p[2], dwell: point.dwell, noCut: point.noCut })),
        pecks: pecked.map(point => point.p[2]),
        peckDwells: state.points.filter(point => point.line === 12 && point.dwell).length,
      };
    });
    assert.equal(report.preview.system, 'five-axis');
    assert.equal(report.preview.issue, null, JSON.stringify(report.preview));
    assert.equal(report.preview.syncCount, 2, '攻丝必须生成同步进刀和反转退刀');
    assert.deepEqual(report.preview.tap.map(point => [point.z, point.feed, point.spindle, point.rpm, point.noCut]), [
      [-6, 600, 1, 600, true], [2, 600, -1, 600, true],
    ]);
    assert.ok(report.preview.spot.some(point => point.z === -5));
    assert.ok(report.preview.pecks.length >= 2 && report.preview.pecks.at(-1) === -8);
    assert.equal(report.preview.peckDwells, report.preview.pecks.length);
    console.log(`PASS 原生循环解释：同步攻丝 ${report.preview.syncCount} 段、点钻与 ${report.preview.pecks.length} 次啄钻`);

    await page.evaluate(() => {
      studio.scene.renderer.setPixelRatio(.6);
      studio.scene.setMachineMode('hidden');
    });
    await page.locator('[data-page=cnc]').click();
    for (const id of ['cnc-power', 'cnc-cycle-reset', 'cnc-servo']) await page.locator('#' + id).click();
    await referenceAxes(page);
    await page.locator('[data-mode=AUTO]').click();
    await page.locator('#feed-override').evaluate(input => {
      input.value = '200'; input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.locator('#spindle-override').evaluate(input => {
      input.value = '50'; input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const tapPointIndex = await page.evaluate(() => studio.state.points.findIndex(point => point.synchronizedSpindle));
    assert.ok(tapPointIndex > 0);
    await page.evaluate(index => {
      const { state, scene } = studio;
      const frame = scene.onFrame;
      window.__nativeTapTiming = { index, start: null, end: null, rpm: null, spindle: null };
      scene.onFrame = time => {
        frame(time);
        const cursor = state.progress * (state.points.length - 1);
        const timing = window.__nativeTapTiming;
        const tapIndex = state.points.findIndex(point => point.synchronizedSpindle);
        if (!state.running || tapIndex < 1 || timing.end !== null) return;
        const fraction = cursor - (tapIndex - 1);
        if (fraction > 0 && fraction < 1) {
          if (timing.start === null) {
            timing.start = time;
            timing.startElapsed = state.elapsed;
            timing.startFraction = fraction;
            timing.rpm = scene.spindleRpm;
            timing.spindle = scene.spindleDirection;
          }
          timing.lastInside = { time, elapsed: state.elapsed, fraction };
        }
        if (fraction >= 1 && timing.start !== null) {
          timing.end = time;
          const span = timing.lastInside.fraction - timing.startFraction;
          timing.effectiveSeconds = (timing.lastInside.elapsed - timing.startElapsed) / span;
          timing.wallSeconds = (timing.lastInside.time - timing.start) / (span * 1000);
        }
      };
    }, tapPointIndex);
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => studio.state.alarm || window.__nativeTapTiming.end !== null,
      null, { timeout: 30000, polling: 10 });
    report.tapRuntime = await page.evaluate(() => ({
      ...window.__nativeTapTiming,
      running: studio.state.running,
      alarm: studio.state.alarm,
      point: studio.state.points.find(value => value.synchronizedSpindle),
      material: studio.scene.inspectMaterialRemoval(),
    }));
    assert.equal(report.tapRuntime.alarm, '');
    assert.equal(report.tapRuntime.rpm, 300, '主轴倍率 50% 应使攻丝转速为 300 rpm');
    assert.equal(report.tapRuntime.spindle, 1, '攻丝进刀保持设定转向');
    assert.ok(Math.abs(report.tapRuntime.effectiveSeconds - 1.6) < 1e-6,
      `8 mm 同步进刀在 300 mm/min 下应耗时 1.6 s，实测 ${report.tapRuntime.effectiveSeconds} s`);
    assert.ok(report.tapRuntime.wallSeconds >= 1.59);
    assert.equal(report.tapRuntime.material.removedVoxels, 0, '攻丝同步行程不得伪作切削去料');
    await page.locator('#cnc-cycle-pause').click();
    assert.equal(await page.evaluate(() => studio.state.running), false);
    console.log(`PASS 面板运行：主轴倍率控制同步转速及导程，实测进度对应耗时 ${report.tapRuntime.effectiveSeconds.toFixed(3)} s`);

    await page.locator('#reset').evaluate(button => button.click());
    const dwellLoaded = await page.evaluate(value => studio.applyWorkspace(value), {
      ...workspace, program: { name: 'MAIN_SPINDLE_DWELL.MPF', text: 'S300 M3\nG4 S30\nG4 F6\nM30' },
    });
    assert.equal(dwellLoaded.loaded, true, JSON.stringify(dwellLoaded));
    await page.waitForFunction(() => studio.scene.voxelBaselineReady);
    report.dwell = await page.evaluate(() => {
      const { state, scene } = studio;
      const animate = scene.onFrame;
      const count = state.points.length - 1;
      const index = state.points.findIndex(point => point.dwell && point.synchronizedSpindle);
      if (index < 1 || !state.points[index + 1]?.dwell) throw new Error('缺少主轴转数及定时停留段');
      // 从两段内部开始，用固定帧时钟检验倍率，排除浏览器调度抖动。
      const advance = (pointIndex, override) => {
        state.progress = (pointIndex - 1 + .2) / count;
        state.resumeProgress = null;
        state.running = true;
        state.spindleOverride = override;
        state.machineLock = true;
        let time = performance.now();
        animate(time);
        const aligned = state.progress;
        for (let i = 0; i < 4; i++) animate(time += 250);
        return (state.progress - aligned) * count;
      };
      try {
        return { turnAt50: advance(index, 50), turnAtZero: advance(index, 0),
          secondsAt50: advance(index + 1, 50) };
      } finally {
        state.running = false;
        state.machineLock = false;
      }
    });
    assert.ok(Math.abs(report.dwell.turnAt50 - 1 / 12) < 1e-7, JSON.stringify(report.dwell));
    assert.equal(report.dwell.turnAtZero, 0);
    assert.ok(Math.abs(report.dwell.secondsAt50 - 1 / 6) < 1e-7, JSON.stringify(report.dwell));

    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.failure = error.stack || error.message;
    console.error(report.failure);
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
