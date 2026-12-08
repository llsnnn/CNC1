// 日期：2026-11-23；执行者：Codex。核对两种铣床的高度场、暂停检查及实际程序运行。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']});
  const report = { date: new Date().toISOString(), models: [], errors: [], pass: false };
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8914/');
    await page.waitForFunction(() => window.studio?.state.loaded);
    const setup = async (model, shape, openSettings = true, fixtureBoxes = []) => {
      const result = await page.evaluate(({model, shape, fixtureBoxes}) => studio.applyWorkspace({
        format: 'bo-cnc-workspace', version: 4, system: 'mill', machineModels: { mill: model },
        settings: { machineModels: { mill: model }, stock: [40,40,100], stockShape: shape, fixtureBoxes },
        controller: { setupTool: 1, tools: { 1: { shape: 'flat', radius: 3, physicalLength: 0 } } },
        program: { name: 'CHECK.CNC', text: 'G90 G0 X40 Y20 Z50\nS600 M3\nG1 X60 Y30 Z0 F200\nM30' }
      }), {model, shape, fixtureBoxes});
      assert.equal(result.loaded, true, JSON.stringify(result));
      assert.equal(result.modelId, model);
      if (openSettings) await page.locator('[data-page=settings]').click();
    };
    const inspect = async (tip, pattern) => {
      await page.evaluate(p => {
        studio.state.manual = true; studio.state.manualPosition = p;
        studio.scene.setPosition(p);
      }, tip);
      await page.locator('#setting-stock-clearance').click();
      const message = await page.locator('#stock-clearance-result').innerText();
      assert.match(message, pattern);
      return message;
    };
    const material = () => page.evaluate(async () => {
      const { values, nx, ny, removedVertices, maxDepthMm } = studio.scene.millSurface;
      const hash = await crypto.subtle.digest('SHA-256', values);
      return { nx, ny, removedVertices, maxDepthMm,
        sha256: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2,'0')).join('') };
    });
    // 每条命令从给定的物理刀位开始，经面板执行，独立的浏览器只使用本测试的工作区。
    const move = async ({mode, start, end, words, prepareSlot = false, fixtureCount = 0}) => {
      const command = `G90 ${words} X${end[0]} Y${end[1]} Z${end[2]}`;
      if (mode === 'AUTO') assert.equal(await page.evaluate(s => studio.applyFile('SWEEP.CNC', s),
        '(HEIGHTFIELD TEST)\n' + command + '\nM30'), true);
      const setupState = await page.evaluate(({start, end, prepareSlot}) => {
        const { state, scene } = studio;
        Object.assign(state, { machinePower: true, servoReady: true, resetRequired: false, manual: true,
          manualPosition: [...start], speed: 1000, rapidOverride: 400 });
        state.referenced.fill(true);
        scene.setPosition(start);
        if (prepareSlot) {
          scene.setSpindleRunning(true);
          scene.updateManualCut([start[0],start[1],start[2]-3],[end[0],end[1],end[2]-3],1,5);
          scene.setSpindleRunning(false);
        }
        return { fixtureCount: scene.fixtureBoxes.length, bounds: scene.stockBounds };
      }, {start, end, prepareSlot});
      assert.equal(setupState.fixtureCount, fixtureCount);
      if (start[0] !== end[0]) {
        assert.ok(start[0] < setupState.bounds.x[0] && end[0] > setupState.bounds.x[1]);
      }
      await page.locator('[data-page=cnc]').click();
      await page.locator(`[data-mode=${mode}]`).click();
      if (mode === 'MDI') await page.locator('#mdi-input').fill(command);
      const before = await material();
      await page.locator('#cnc-cycle-start').click();
      await page.waitForFunction(({mode,end}) => {
        const { state, scene } = studio;
        return !state.running && (state.collisionStop || state.alarm ||
          (mode === 'AUTO' ? state.progress >= 1 : !state.mdiReturn && end.every((v,i) => Math.abs(v-scene.currentPoint[i]) < 1e-6)));
      }, {mode,end}, { timeout: 20000 });
      const outcome = await page.evaluate(() => ({ alarm: studio.state.alarm, stopped: studio.state.collisionStop,
        collision: studio.state.collisionReport, finalPosition: [...studio.scene.currentPoint] }));
      return { mode, command, start, end, before, after: await material(), ...outcome };
    };
    const checkStop = async (run, expectedLine, target = 'mill-stock') => {
      assert.equal(run.stopped, true, JSON.stringify(run));
      assert.equal(run.collision.status, 'collision', JSON.stringify(run.collision));
      assert.equal(run.collision.target, target, JSON.stringify(run.collision));
      if (target === 'fixture') {
        assert.equal(run.collision.method, 'linear-cylindrical-fixture-sweep');
        assert.equal(run.collision.contact.component, 'cutter');
        assert.equal(run.collision.contact.fixtureNumber, 1);
        assert.match(run.alarm, /切削刃包络与矩形夹具 1/);
      } else {
        assert.equal(run.collision.method, 'sampled-heightfield-sweep');
        assert.equal(run.collision.contact.component, 'shank');
        assert.match(run.alarm, /高度场碰撞筛查发现刀具刀杆/);
      }
      assert.equal(run.collision.sourceLine, expectedLine);
      assert.ok(run.collision.fraction > 0 && run.collision.fraction < 1, JSON.stringify(run.collision));
      assert.deepEqual(run.before, run.after, '超前碰撞检查改动了已提交的材料高度或计数');
      assert.deepEqual(run.finalPosition, run.start, '发生报警的程序段不应提交运动');
      await page.locator('#cnc-cycle-start').click();
      assert.deepEqual(await page.evaluate(() => [studio.state.collisionStop, studio.state.running, studio.scene.currentPoint]),
        [true, false, run.finalPosition]);
      await page.locator('#cnc-cycle-reset').click();
      assert.equal(await page.evaluate(() => studio.state.collisionStop), false);
      await page.keyboard.press('Escape');
    };
    for (const model of ['mill-original','haas-mill']) {
      await setup(model, 'box');
      const setupData = await page.evaluate(() => {
        const s = studio.scene, surface = s.millSurface, parts = s.tool.userData.nonCuttingProfile;
        return { x: surface.startX + surface.width / 2, y: surface.startY + surface.length / 2,
          cutterRadius: s.tool.userData.fixtureCuttingProfile[0].radius,
          shankStart: Math.min(...parts.filter(c => c.role === 'shank').map(c => c.lower)),
          holderStart: Math.min(...parts.filter(c => c.role === 'holder').map(c => c.lower)) };
      });
      const {x, y, shankStart, holderStart} = setupData;
      assert.deepEqual([x,y], [50,25]);
      const sample = {model, ...setupData};
      sample.above = await inspect([x, y, 2], /无重叠/);
      sample.shank = await inspect([x, y, -shankStart - 1], /刀杆在工件坐标/);
      sample.holder = await inspect([x, y, -holderStart - 1], /刀柄在工件坐标/);
      sample.removed = await page.evaluate(({x,y,shankStart}) => {
        const s = studio.scene;
        s.setSpindleRunning(true);
        s.updateManualCut([x-6,y,-shankStart-4],[x+6,y,-shankStart-4], 1, 5);
        s.setSpindleRunning(false);
        return s.millSurface.removedVertices;
      }, setupData);
      assert.ok(sample.removed > 0);
      sample.groove = await inspect([x, y, -shankStart - 1], /无重叠/);
      sample.wall = await inspect([x, y + 8, -shankStart - 1], /刀杆在工件坐标/);
      await page.keyboard.press('Escape');
      await setup(model, 'cylinder');
      sample.circularCorner = await inspect([19, 19, -shankStart - 1], /无重叠/);
      sample.circularEdge = await inspect([19, 0, -shankStart - 1], /刀杆在工件坐标/);
      report.models.push(sample);
      await page.keyboard.press('Escape');
      await setup(model, 'box', false);
      const z = -Math.ceil(shankStart) - 2, left = [x-30,y,z], right = [x+30,y,z];
      sample.runtime = [];
      for (const mode of ['AUTO','MDI']) {
        const hit = await move({mode,start:left,end:right,words:'G0 M5'});
        sample.runtime.push({ name:'横移段中穿料', ...hit });
        await checkStop(hit, mode === 'AUTO' ? 2 : 1);
      }
      // MDI 在同一高度场上执行，保留先前加工出的宽槽。
      const groove = await move({mode:'MDI',start:left,end:right,words:'G0 M5',prepareSlot:true});
      sample.runtime.push({ name:'沿已加工宽槽横移', ...groove });
      assert.equal(groove.stopped, false, JSON.stringify(groove));
      assert.equal(groove.alarm, ''); assert.deepEqual(groove.finalPosition, right);
      assert.ok(groove.before.removedVertices > 0); assert.deepEqual(groove.before, groove.after);
      await page.keyboard.press('Escape');
      const above = [x,y,3], bottom = [x,y,z];
      const plungeRapid = await move({mode:'AUTO',start:above,end:bottom,words:'G0 M5'});
      sample.runtime.push({ name:'同轨迹快速下移', ...plungeRapid });
      await checkStop(plungeRapid, 2);
      const plungeCut = await move({mode:'AUTO',start:above,end:bottom,words:'G1 S800 M3 F2400'});
      sample.runtime.push({ name:'同轨迹轴向切削', ...plungeCut });
      assert.equal(plungeCut.stopped, false, JSON.stringify(plungeCut));
      assert.equal(plungeCut.alarm, ''); assert.deepEqual(plungeCut.finalPosition, bottom);
      assert.ok(plungeCut.after.removedVertices > plungeCut.before.removedVertices);
      assert.ok(Math.abs(plungeCut.after.maxDepthMm + z) < 1e-5);
      await page.keyboard.press('Escape');
      // 在同一路径上，夹具中心与刀刃等高。直线首次触及时刀心距左侧面恰为刀刃半径。
      const stockFraction = sample.runtime[0].collision.fraction;
      for (const [name, fixtureX, target, mode] of [
        ['先遇毛坯、后遇夹具', 14, 'mill-stock', 'AUTO'],
        ['先遇夹具、后遇毛坯', -24, 'fixture', 'MDI'],
      ]) {
        const fixture = { center: [fixtureX, 0, z + 2], size: [2,2,2] };
        await setup(model, 'box', false, [fixture]);
        const fixtureFraction = (x + fixtureX - fixture.size[0] / 2 - setupData.cutterRadius - left[0]) / (right[0] - left[0]);
        assert.ok(fixtureFraction > 0 && fixtureFraction < 1);
        assert.equal(fixtureFraction < stockFraction, target === 'fixture');
        const hit = await move({mode, start:left, end:right, words:'G0 M5', fixtureCount:1});
        sample.runtime.push({ name, fixture, fixtureFraction, stockFraction, ...hit });
        await checkStop(hit, mode === 'AUTO' ? 2 : 1, target);
        assert.ok(Math.abs(hit.collision.fraction - Math.min(fixtureFraction, stockFraction)) < 1e-7);
      }
    }
    assert.deepEqual(report.errors, []); report.pass = true;
    console.log(JSON.stringify(report));
  } finally {
    fs.writeFileSync(path.join(__dirname, '../.codex/mill-stock-fixture-order-browser-report.json'), JSON.stringify(report,null,2),'utf8');
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
