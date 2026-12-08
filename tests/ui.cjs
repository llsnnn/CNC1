// 日期：2026-11-09；执行者：Codex。通过真实浏览器操作验证界面。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const results = [];
const errors = [];
const modelRequests = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', entry => { if (entry.type() === 'error') errors.push(entry.text()); });
  page.on('request', request => { if (/\.stl(?:\?|$)/i.test(request.url())) modelRequests.push(request.url()); });
  const check = async (name, action) => {
    try { await action(); results.push({ name, pass: true }); console.log(`PASS ${name}`); }
    catch (error) { results.push({ name, pass: false, error: error.stack }); console.log(`FAIL ${name}: ${error.message}`); await close(); }
  };
  const state = () => page.evaluate(() => { const {compiled, blocks, sourcePoints, ...rest}=studio.state; return {...rest,points:rest.points.length}; });
  const close = async () => { if (await page.locator('#drawer').evaluate(x => x.open)) { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('#drawer').open); } };
  const range = (id, value) => page.locator(id).evaluate((element, next) => { element.value = next; element.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8765/');
  await page.waitForFunction(() => window.studio?.state.loaded);
  await page.evaluate(()=>{studio.scene.renderer.shadowMap.enabled=false;studio.scene.renderer.setPixelRatio(.75);studio.scene.resize();});
  const boot = async () => {
    const opened = await page.locator('#drawer').evaluate(x=>x.open);
    if(!opened) await page.locator('[data-page=cnc]').click();
    if(!await page.evaluate(()=>studio.state.machinePower)) await page.locator('#cnc-power').click();
    await page.locator('#cnc-cycle-reset').click();
    if(!await page.evaluate(()=>studio.state.servoReady)) await page.locator('#cnc-servo').click();
    await page.locator('[data-mode=REF]').click(); await page.locator('#cnc-home').click();
    await page.waitForFunction(()=>!studio.state.running && !studio.state.mdiReturn);
    await page.locator('[data-mode=AUTO]').click();
    if(!opened) await close();
  };
  await boot();


  await check('程序化机床装配与EX10成功载入', async () => {
    assert.equal((await state()).points, 5803);
    assert.equal(await page.locator('#axis-count').textContent(), 'X / Y / Z');
    const model = await page.evaluate(() => {
      let meshes = 0;
      studio.scene.machine.traverse(item => { if (item.isMesh) meshes++; });
      const gl = studio.scene.renderer.getContext();
      const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let colored = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] > 16) colored++;
      return { meshes, colored };
    });
    assert.ok(model.meshes > 120, `装配网格数量：${model.meshes}`);
    assert.ok(model.colored > 1000, `画布可见像素：${model.colored}`);
    assert.deepEqual(modelRequests, []);
    const colors = await page.evaluate(() => {
      const s = studio.scene, checks = [];
      for (const number of [1, 2, 3]) {
        s.makeTool(number);
        const body = s.tool.getObjectByName('mill-cutting-body');
        const shank = s.tool.getObjectByName('mill-tool-shank');
        const ball = s.tool.getObjectByName('mill-ball-tip');
        checks.push({ number, body: body.material.color.getHex(), shank: shank.material.color.getHex(), ball: ball?.material.color.getHex() });
      }
      s.makeTool(1); s.setPosition(s.currentPoint);
      return { checks, stock: s.stockMesh.material.color.getHex() };
    });
    for (const check of colors.checks) {
      assert.equal(check.body, 0xffc928); assert.equal(check.shank, 0xffc928);
      if (check.number === 2) assert.equal(check.ball, 0xffc928);
      assert.notEqual(check.body, colors.stock);
    }
    const stock = await page.evaluate(() => studio.scene.inspectMaterialRemoval());
    assert.equal(stock.stockFitsPath, true);
    assert.equal(stock.maxDepthMm, 0);
    assert.ok((await page.locator('#program-meta').textContent()).includes('刀路未进入毛坯'));
  });
  await check('回放、暂停、倍率、复位与单段', async () => {
    await page.locator('#play').click();
    await page.waitForFunction(() => studio.state.progress > .0005);
    const clearance = await page.evaluate(() => studio.scene.inspectMillClearance());
    assert.deepEqual(clearance.spindleHousingIntersections, []);
    assert.deepEqual(clearance.spindleRotorIntersections, []);
    assert.deepEqual(clearance.spindleStockIntersections, []);
    assert.deepEqual(clearance.spindleTableIntersections, []);
    assert.ok(Math.abs(clearance.toolMountGap) < .01, `刀具挂接间隙：${clearance.toolMountGap}`);
    assert.ok(clearance.spindleRoofClearance > 0, `主轴头到顶梁净空：${clearance.spindleRoofClearance}`);
    assert.ok(Math.abs(clearance.stockTableGap) < .01, `毛坯与工作台间隙：${clearance.stockTableGap}`);
    assert.ok(clearance.toolTableClearance > 0, `刀具到工作台净空：${clearance.toolTableClearance}`);
    await page.locator('#play').click();
    const stopped = (await state()).progress;
    await pause(300);
    assert.equal((await state()).progress, stopped);
    await range('#speed', 200);
    assert.equal((await state()).speed, 200);
    await page.locator('#reset').click();
    assert.equal((await state()).progress, 0);
    await page.locator('#single-block').click();
    await page.locator('#play').click();
    await page.waitForFunction(() => !studio.state.running && studio.state.progress > 0);
    assert.ok((await state()).progress < .001);
    await page.locator('#single-block').click();
    await page.locator('#reset').click();
  });
  await check('铣削刀路贴合毛坯并按进给深度显示去料', async () => {
    await page.locator('#workspace-menu').click();
    await page.locator('#sample-mill-cut').click();
    await page.waitForFunction(() => studio.state.loaded && studio.state.name === 'MILLING-REMOVAL.cnc');
    assert.equal(await page.evaluate(() => studio.scene.inspectMaterialRemoval().stockFitsPath), true);
    await range('#timeline', 750);
    const cut = await page.evaluate(() => studio.scene.inspectMaterialRemoval());
    assert.ok(cut.removedVertices > 0);
    assert.ok(cut.maxDepthMm >= 4.9, `切削深度：${cut.maxDepthMm}`);
    assert.ok((await page.locator('#program-meta').textContent()).includes('已去料'));
    await page.screenshot({ path: path.join(root, 'screenshots/milling-removal.png') });
    const fidelity = await page.evaluate(() => {
      const scene = studio.scene;
      const saved = {
        dimensions: [...scene.stockDimensions],
        points: studio.state.points,
        tool: scene.cutTool || 1,
        progress: studio.state.progress,
        surfaceCellMm: Math.max(scene.millSurface.cellX, scene.millSurface.cellY),
      };
      let result;
      try {
        const vertical = [{ p: [0, 0, 0] }, { p: [0, 0, -5], spindle: 1, toolRadius: 3 }];
        scene.makeStock([20, 20, 10], vertical);
        scene.resetMaterialRemoval(vertical, 1);
        const mesh = scene.stockMesh;
        const geometry = mesh.geometry;
        scene.updateMaterialRemoval(vertical, 0, 1);
        const contact = scene.inspectMaterialRemoval();
        scene.updateMaterialRemoval(vertical, .01, 1);
        const shallow = scene.inspectMaterialRemoval();
        scene.updateMaterialRemoval(vertical, .05, 1);
        const middle = scene.inspectMaterialRemoval();
        scene.updateMaterialRemoval(vertical, .1, 1);
        const deeper = scene.inspectMaterialRemoval();
        const flatMeshReused = scene.stockMesh === mesh && scene.stockMesh.geometry === geometry;

        const ball = [{ p: [0, 0, 0] }, { p: [0, 0, -3], spindle: 1, toolRadius: 3 }];
        scene.makeStock([20, 20, 10], ball);
        scene.resetMaterialRemoval(ball, 2);
        scene.updateMaterialRemoval(ball, .5, 2);
        const surface = scene.millSurface;
        const depthAt = (x, y) => {
          const i = Math.round((x - surface.startX) / surface.cellX);
          const j = Math.round((y - surface.startY) / surface.cellY);
          return -surface.values[j * (surface.nx + 1) + i];
        };
        const stats = scene.inspectMaterialRemoval();
        const actual = surface.values.reduce((current, value) => ({
          removedVertices: current.removedVertices + (value < -1e-4 ? 1 : 0),
          minimum: Math.min(current.minimum, value),
        }), { removedVertices: 0, minimum: 0 });
        result = {
          contact,
          shallow,
          middle,
          deeper,
          flatMeshReused,
          cell: stats.surfaceCellMm,
          ballCenterDepth: depthAt(0, 0),
          ballEdgeDepth: depthAt(2, 0),
          cachedStatsMatch: stats.removedVertices === actual.removedVertices && Math.abs(stats.maxDepthMm + actual.minimum) < 1e-6,
          defaultSurfaceCellMm: saved.surfaceCellMm,
        };
      } finally {
        scene.makeStock(saved.dimensions, saved.points);
        scene.resetMaterialRemoval(saved.points, saved.tool);
        scene.updateMaterialRemoval(saved.points, saved.progress, saved.tool);
      }
      return result;
    });
    assert.equal(fidelity.contact.maxDepthMm, 0, '刀具刚接触工件时不应提前去料');
    assert.ok(Math.abs(fidelity.shallow.maxDepthMm - .05) < .01, `竖直下刀初始切深：${fidelity.shallow.maxDepthMm}`);
    assert.ok(Math.abs(fidelity.middle.maxDepthMm - .25) < .01, `竖直下刀中段切深：${fidelity.middle.maxDepthMm}`);
    assert.ok(Math.abs(fidelity.deeper.maxDepthMm - .5) < .01, `竖直下刀后段切深：${fidelity.deeper.maxDepthMm}`);
    assert.ok(fidelity.shallow.maxDepthMm < fidelity.middle.maxDepthMm && fidelity.middle.maxDepthMm < fidelity.deeper.maxDepthMm, '竖直下刀切深应随进度连续增加');
    assert.equal(fidelity.flatMeshReused, true, '铣削回放必须复用毛坯网格');
    assert.ok(fidelity.cell <= .5, `高度场采样间距：${fidelity.cell} mm`);
    assert.ok(fidelity.defaultSurfaceCellMm <= .5, `默认毛坯高度场采样间距：${fidelity.defaultSurfaceCellMm} mm`);
    assert.ok(fidelity.ballCenterDepth > fidelity.ballEdgeDepth * 1.8, `球头中心/边缘切深：${fidelity.ballCenterDepth}/${fidelity.ballEdgeDepth} mm`);
    assert.equal(fidelity.cachedStatsMatch, true, '增量去料统计需与高度场一致');
    await page.locator('#reset').click();
    assert.deepEqual(await page.evaluate(() => {
      const { removedVertices, maxDepthMm } = studio.scene.inspectMaterialRemoval();
      return { removedVertices, maxDepthMm };
    }), { removedVertices: 0, maxDepthMm: 0 });
    await page.locator('#workspace-menu').click();
    await page.locator('#sample-mill').click();
    await page.waitForFunction(() => studio.state.loaded && studio.state.name === 'EX10.cnc' && studio.state.points.length === 5803);
  });
  await check('0iM关键轴位刀具、主轴壳体、毛坯和工作台无穿透', async () => {
    const reports = await page.evaluate(() => {
      const points = studio.state.points;
      const minimumZ = points.reduce((lowest, point) => point.p[2] < lowest.p[2] ? point : lowest, points[0]);
      const maximumZ = points.reduce((highest, point) => point.p[2] > highest.p[2] ? point : highest, points[0]);
      const maximumX = points.reduce((highest, point) => point.p[0] > highest.p[0] ? point : highest, points[0]);
      const maximumY = points.reduce((highest, point) => point.p[1] > highest.p[1] ? point : highest, points[0]);
      const samples = [points[0], minimumZ, maximumZ, maximumX, maximumY, points.at(-1)];
      const results = samples.map(({ p }) => {
        studio.scene.setPosition(p);
        return { position: p, ...studio.scene.inspectMillClearance() };
      });
      studio.scene.setPosition(points[0].p);
      return results;
    });
    for (const report of reports) {
      assert.deepEqual(report.spindleHousingIntersections, [], `刀位 ${report.position} 与主轴壳体相交`);
      assert.deepEqual(report.spindleRotorIntersections, [], `刀位 ${report.position} 刀具与主轴转子相交`);
      assert.deepEqual(report.spindleStockIntersections, [], `刀位 ${report.position} 主轴与毛坯相交`);
      assert.deepEqual(report.spindleTableIntersections, [], `刀位 ${report.position} 主轴与工作台相交`);
      assert.ok(Math.abs(report.toolMountGap) < .01, `刀位 ${report.position} 挂接偏差 ${report.toolMountGap}`);
      assert.ok(report.spindleRoofClearance > 0, `刀位 ${report.position} 主轴头/顶梁间隙 ${report.spindleRoofClearance}`);
      assert.ok(Math.abs(report.stockTableGap) < .01, `刀位 ${report.position} 毛坯/工作台间隙 ${report.stockTableGap}`);
      assert.ok(report.toolTableClearance > 0, `刀位 ${report.position} 刀具/工作台间隙 ${report.toolTableClearance}`);
      assert.ok(Math.abs(report.toolTipY - (report.stockTopY + report.position[2] * 2.1)) < .01);
    }
  });
  await check('时间轴定位、剩余位移与终点状态', async () => {
    await range('#timeline', 500);
    assert.equal((await state()).progress, .5);
    const absoluteX = await page.locator('#axis-x').textContent();
    await page.locator('[data-coordinate=remaining]').click();
    assert.notEqual(await page.locator('#axis-x').textContent(), absoluteX);
    await range('#timeline', 1000);
    assert.equal(await page.locator('#run-state-text').textContent(), '回放完成');
    assert.equal(await page.locator('#axis-x').textContent(), '+000.000');
    await page.locator('[data-coordinate=work]').click();
    await page.locator('#reset').click();
  });
  await check('视图、缩放、线框与三种显隐', async () => {
    const distance = () => page.evaluate(() => studio.scene.camera.position.distanceTo(studio.scene.controls.target));
    const before = await distance();
    await page.locator('#zoom-in').click();
    assert.ok(await distance() < before);
    await page.locator('[data-view=top]').click();
    assert.ok(await page.evaluate(() => studio.scene.camera.position.y > 3000));
    await page.locator('[data-view=iso]').click();
    await page.locator('#toggle-wire').click();
    assert.equal(await page.evaluate(() => {
      let wireframe;
      studio.scene.machine.traverse(item => { if (item.isMesh && wireframe === undefined) wireframe = item.material.wireframe; });
      return wireframe;
    }), true);
    assert.equal(await page.evaluate(() => studio.scene.stock.children[0].material.wireframe), false);
    await page.locator('#toggle-wire').click();
    for (const [id, group] of [['#toggle-path', 'path'], ['#toggle-stock', 'stock'], ['#toggle-machine', 'machine']]) {
      await page.locator(id).click();
      assert.equal(await page.evaluate(name => studio.scene[name].visible, group), false);
      await page.locator(id).click();
      assert.equal(await page.evaluate(name => studio.scene[name].visible, group), true);
    }
  });
  await check('视窗视图、外罩模式、网格和测距', async () => {
    await page.locator('#view-menu').click();
    await page.locator('[data-camera-view=right]').click();
    assert.equal(await page.evaluate(() => studio.scene.view), 'right');
    await page.locator('#view-grid').uncheck();
    await page.locator('#view-axes').check();
    assert.equal(await page.evaluate(() => studio.scene.axesHelper.visible), true);
    await close();
    await page.locator('#machine-display').click();
    assert.equal(await page.evaluate(() => studio.scene.machineMode), 'transparent');
    assert.equal(await page.evaluate(() => studio.scene.shell.children[0].material.opacity), .16);
    await page.locator('#machine-display').click();
    assert.equal(await page.evaluate(() => studio.scene.shell.visible), false);
    await page.locator('#machine-display').click();
    assert.equal(await page.evaluate(() => studio.scene.shell.visible), true);
    const distance = await page.evaluate(() => studio.scene.setMeasurement(studio.scene.workOrigin, studio.scene.workOrigin.clone().add(studio.scene.workOrigin.clone().set(210, 0, 0))));
    assert.equal(distance, 100);
    await page.evaluate(() => { studio.scene.fit('iso'); studio.scene.setMachineMode('hidden'); });
    await page.locator('#measure').click();
    assert.equal(await page.locator('#measure').getAttribute('aria-pressed'), 'true');
    const projected = await page.evaluate(() => {
      const mesh = studio.scene.stock.children.find(item => item.isMesh);
      const a = studio.scene.stockCenter.clone();
      a.y = studio.scene.workOrigin.y;
      a.x -= 20;
      const b = a.clone();
      b.x += 42;
      const rect = studio.scene.renderer.domElement.getBoundingClientRect();
      const screen = point => {
        point.project(studio.scene.camera);
        return { x: rect.left + (point.x + 1) * rect.width / 2, y: rect.top + (1 - point.y) * rect.height / 2 };
      };
      return [screen(a), screen(b)];
    });
    await page.mouse.click(projected[0].x, projected[0].y);
    await page.mouse.click(projected[1].x, projected[1].y);
    const measurement = await page.locator('#measure-readout').textContent();
    assert.match(measurement, /两点距离\s+[\d.]+ mm/);
    assert.ok(Number(measurement.match(/[\d.]+(?= mm$)/)?.[0]) > 0);
    assert.equal(await page.locator('#measure').getAttribute('aria-pressed'), 'false');
  });
  await check('独立CNC操作面板驱动三轴点动与预览控制', async () => {
    await boot();
    await page.locator('[data-page=cnc]').click();
    assert.equal(await page.locator('#drawer').getAttribute('class'), 'cnc-drawer');
    assert.equal(await page.locator('.cnc-mode-key').count(), 6);
    assert.ok(await page.locator('.cnc-data-key').count() >= 40);
    assert.equal(await page.locator('.cnc-console button:not(:has(svg))').count(), 0, '每个控制按键应有图标');
    assert.doesNotMatch(await page.locator('body').innerText(), /\u65af\u6c83|\u0053\u0057-\u0043\u004e\u0043/i);
    assert.ok(await page.locator('#cnc-screen-content').textContent().then(text => text.includes('绝对') && text.includes('G54')));
    await page.locator('.cnc-softkeys [data-screen=OFFSET]').click();
    assert.equal(await page.evaluate(() => studio.state.cncScreen), 'OFFSET');
    assert.ok((await page.locator('#cnc-screen-content').textContent()).includes('G54'));
    await page.locator('.cnc-screen-tab[data-screen=POS]').click();
    assert.equal(await page.evaluate(() => studio.state.cncScreen), 'POS');
    await range('#feed-override', 100);
    await range('#rapid-override', 100);
    await range('#spindle-override', 100);
    await page.screenshot({ path: path.join(root, 'screenshots/cnc-panel-desktop.png') });
    assert.equal(await page.locator('#mdi-input').isDisabled(), false, 'AUTO 模式应允许程序行搜索');
    assert.equal(await page.locator('[data-key=N]').isDisabled(), false, 'AUTO 模式应允许输入 N 行号');
    await page.locator('[data-screen=PROG]').first().click();
    for (const key of ['N', '0', '0', '0', '8']) await page.locator(`[data-key="${key}"]`).click();
    await page.locator('[data-action=input]').click();
    assert.equal(await page.evaluate(() => studio.state.searchLine), 7);
    assert.equal(await page.locator('.cnc-program-line.selected').getAttribute('data-edit-line'), '7');
    assert.equal(await page.evaluate(() => studio.state.progress), 0, '程序搜索不能移动机床或改变刀路进度');
    await page.locator('[data-action=clear]').click();
    const coordinateButtonLayout = await page.evaluate(() => ['#cnc-set-zero', '#cnc-zero-relative'].map(selector => {
      const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
      return { x, y, width, height };
    }));
    assert.equal(coordinateButtonLayout[0].y, coordinateButtonLayout[1].y, '坐标功能按钮应位于同一独立行');
    assert.ok(coordinateButtonLayout[0].x + coordinateButtonLayout[0].width <= coordinateButtonLayout[1].x, '坐标功能按钮不得重叠');
    assert.ok(coordinateButtonLayout[0].width >= 100 && coordinateButtonLayout[1].width >= 100, '坐标功能按钮应有足够文字宽度');
    await page.locator('[data-screen=POS]').first().click();
    await page.locator('.cnc-softkeys [data-screen=MESSAGE]').click();
    assert.ok((await page.locator('#cnc-screen-content').textContent()).includes('无未读消息'));
    await page.locator('.cnc-softkeys [data-screen=ALARM]').click();
    assert.ok((await page.locator('#cnc-screen-content').textContent()).includes('无活动报警'));
    await page.locator('[data-screen=POS]').first().click();
    await page.locator('#cnc-power').click();
    assert.equal(await page.evaluate(() => studio.state.machinePower), false);
    assert.equal(await page.locator('#cnc-cycle-start').isDisabled(), true);
    await page.locator('#cnc-power').click();
    assert.equal(await page.evaluate(() => studio.state.servoReady), false);
    await page.locator('#cnc-cycle-reset').click();
    await page.locator('#cnc-servo').click();
    assert.equal(await page.evaluate(() => studio.state.servoReady), true);
    await page.locator('[data-mode=JOG]').click();
    assert.equal(await page.locator('#cnc-cycle-start').isDisabled(), true);
    await page.locator('[data-jog-step="1"]').click();
    const beforeJog = await page.evaluate(() => studio.state.manual ? studio.state.manualPosition[0] : studio.state.points[0].p[0]);
    await page.locator('[data-jog=X][data-direction="1"]').click();
    assert.equal(await page.evaluate(() => studio.state.manualPosition[0]), beforeJog + 1);
    assert.ok((await page.locator('#cnc-screen-content').textContent()).includes((beforeJog + 1).toFixed(3)));
    await page.locator('[data-position-page=relative]').click();
    await page.locator('#cnc-zero-relative').click();
    assert.ok((await page.locator('#cnc-screen-content').textContent()).includes('0.000'));
    await page.locator('[data-position-page=absolute]').click();
    await page.locator('#cnc-set-zero').click();
    assert.equal(await page.locator('#touch-form').count(),1);
    await page.locator('#cnc-spindle').click();
    assert.equal(await page.evaluate(() => studio.state.spindleOn), true);
    assert.equal(await page.evaluate(() => studio.scene.spindleRunning), true);
    await page.waitForFunction(() => Math.abs(studio.scene.axes.rotor.rotation.y) > .01, null, { timeout: 10000 });
    await range('#spindle-override', 150);
    assert.equal(await page.evaluate(() => studio.scene.spindleRpm), 1200);
    await page.locator('#cnc-spindle').click();
    await page.locator('#cnc-spindle-direction').click();
    assert.equal(await page.evaluate(() => studio.scene.spindleDirection), -1);
    await page.locator('#cnc-spindle-direction').click();
    await page.locator('#cnc-coolant').click();
    assert.equal(await page.evaluate(() => studio.scene.coolantJet.visible), true);
    await page.locator('#cnc-worklight').click();
    assert.equal(await page.evaluate(() => studio.scene.workLight.intensity), 3.2);
    await range('#rapid-override', 25);
    assert.equal(await page.evaluate(() => studio.state.rapidOverride), 25);
    await page.locator('#cnc-dry-run').click();
    assert.equal(await page.evaluate(() => studio.state.dryRun), true);
    await page.locator('#cnc-cycle-reset').click();
    await page.locator('#cnc-dry-run').click();
    assert.equal(await page.evaluate(() => studio.state.dryRun), false);
    await range('#rapid-override', 100);
    await page.locator('#door-toggle').click();
    assert.equal(await page.evaluate(() => studio.scene.doorOpen), true);
    await page.waitForFunction(() => Math.abs(studio.scene.axes.doors.children[0].position.x - studio.scene.axes.doors.children[0].userData.homeX) > 1, null, { timeout: 10000 });
    await page.locator('[data-mode=REF]').click();
    await page.locator('#cnc-home').click();
    await page.waitForFunction(() => !studio.state.running && !studio.state.mdiReturn);
    assert.deepEqual(await page.evaluate(() => studio.state.manualPosition), [0, 0, 50]);
    await page.locator('#door-toggle').click();
    await page.locator('[data-mode=AUTO]').click();
    assert.equal(await page.locator('#cnc-cycle-start').isDisabled(), false);
    await page.locator('#cnc-single').click();
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => !studio.state.running && studio.state.progress > 0);
    await page.locator('#cnc-single').click();
    await page.locator('#cnc-cycle-reset').click();
    await page.locator('#cnc-machine-lock').click();
    const lockedPoint = await page.evaluate(() => studio.scene.currentPoint);
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => studio.state.progress > .0005);
    assert.deepEqual(await page.evaluate(() => studio.scene.currentPoint), lockedPoint);
    await page.locator('#cnc-stop').click();
    await page.locator('#cnc-machine-lock').click();
    await page.locator('#cnc-cycle-reset').click();
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => studio.state.running);
    assert.equal(await page.evaluate(() => studio.scene.doorOpen), false);
    await page.locator('#cnc-stop').click();
    await page.waitForFunction(() => !studio.state.running);
    await page.locator('#cnc-cycle-start').click();
    await page.waitForFunction(() => studio.state.running);
    await page.locator('#cnc-estop').click();
    assert.equal(await page.evaluate(() => studio.state.emergencyStop), true);
    assert.equal(await page.evaluate(() => studio.scene.spindleRunning), false);
    assert.equal(await page.locator('#cnc-cycle-start').isDisabled(), true);
    await page.locator('#cnc-estop').click();
    assert.equal(await page.evaluate(() => studio.state.emergencyStop), false);
    await page.locator('#cnc-cycle-reset').click();
    assert.equal(await page.evaluate(() => studio.state.alarm), '');
    await page.locator('#cnc-servo').click();
    await page.locator('[data-mode=REF]').click();
    await page.locator('#cnc-home').click();
    await page.waitForFunction(()=>!studio.state.running && !studio.state.mdiReturn);
    await page.locator('[data-mode=MDI]').click();
    await page.locator('[data-key=G]').click();
    await page.locator('[data-key="0"]').click();
    assert.equal(await page.locator('#mdi-input').inputValue(), 'G0');
    await page.locator('[data-action=delete]').click();
    assert.equal(await page.locator('#mdi-input').inputValue(), 'G');
    await page.locator('[data-action=clear]').click();
    assert.equal(await page.locator('#mdi-input').inputValue(), '');
    await page.locator('#mdi-input').fill('G1X12Y4Z20');
    await page.locator('[data-action=input]').click();
    assert.ok((await page.locator('#toast').textContent()).includes('MDI 输入完成'));
    await page.locator('#cnc-cycle-start').click();
    assert.ok(await page.evaluate(() => studio.state.mdiReturn && studio.state.points.length === 2));
    await page.locator('#cnc-stop').click();
    await page.locator('#cnc-cycle-start').click();
    assert.equal(await page.evaluate(() => studio.state.running), true);
    await page.locator('#cnc-cycle-reset').click();
    assert.equal(await page.evaluate(() => studio.state.mdiReturn), null);
    await page.locator('[data-mode=EDIT]').click();
    await page.locator('.cnc-program-line[data-edit-line="0"]').click();
    await page.locator('#mdi-input').fill('G21G90');
    await page.locator('[data-action=alter]').click();
    await page.locator('[data-action=input]').click();
    assert.equal(await page.evaluate(() => studio.state.text.split(/\r?\n/)[0]), 'G21G90');
    await page.locator('#close-drawer').click();
  });
  await check('跳段键跳过斜线程序段并可恢复', async () => {
    await page.evaluate(() => studio.applyFile('SKIP.cnc', 'G0X0Y0Z10\n/G1X20Y0Z0F100\nG1X30Y0Z5F100'));
    assert.equal(await page.evaluate(() => studio.state.sourcePoints.length), 3);
    await page.locator('[data-page=cnc]').click();
    await page.locator('#cnc-block-skip').click();
    assert.equal(await page.evaluate(() => studio.state.points.length), 2);
    await page.locator('#cnc-block-skip').click();
    assert.equal(await page.evaluate(() => studio.state.points.length), 3);
    await page.locator('#close-drawer').click();
    await page.reload();
    await page.waitForFunction(() => studio.state.loaded);
  });
  await check('0iT系统切换与快速重复切换', async () => {
    await page.locator('#system').selectOption('turn');
    await page.waitForFunction(() => studio.state.loaded && studio.state.system === 'turn');
    assert.equal(await page.locator('#row-y').isVisible(), false);
    assert.equal(await page.locator('#axis-count').textContent(), 'X / Z');
    assert.ok((await page.locator('#program-meta').textContent()).includes('演示'));
    const turnToolColors = await page.evaluate(() => {
      const nodes = [];
      studio.scene.tool.traverse(object => {
        if (object.isMesh && ['lathe-cutting-insert', 'lathe-tool-bar'].includes(object.name)) nodes.push({ name: object.name, color: object.material.color.getHex() });
      });
      return nodes;
    });
    assert.deepEqual(turnToolColors, [{ name: 'lathe-cutting-insert', color: 0xffcf24 }, { name: 'lathe-tool-bar', color: 0xffc928 }]);
    const turnClearance = await page.evaluate(() => {
      const points = studio.state.points;
      const reports = [];
      studio.scene.resetMaterialRemoval(points, 1);
      for (let index = 0; index < points.length; index++) {
        const first = index ? points[index - 1].p : points[0].p;
        const last = points[index].p;
        for (let step = index ? 1 : 8; step <= 8; step++) {
          const blend = step / 8;
          const point = first.map((value, axis) => value + (last[axis] - value) * blend);
          const progress = index ? (index - 1 + blend) / (points.length - 1) : 0;
          studio.scene.updateMaterialRemoval(points, progress, 1);
          studio.scene.setPosition(point);
          reports.push({ point, ...studio.scene.inspectTurnClearance() });
        }
      }
      return reports;
    });
    for (const report of turnClearance) {
      assert.ok(report.toolTipError < .01, `刀尖偏差 ${report.toolTipError}`);
      assert.equal(report.toolMountedToTurret, true);
      assert.equal(report.toolLocalMountError, 0, '车刀局部安装点在运动中改变');
      assert.ok(Math.abs(report.toolSeatContactGap) < .01, `刀杆与刀座安装面偏差 ${report.toolSeatContactGap}`);
      assert.equal(report.toolHolderStockIntersection, false, `刀杆与毛坯干涉 ${report.point}`);
      assert.equal(report.turretSeatStockIntersection, false, `刀塔与毛坯干涉 ${report.point}`);
      assert.deepEqual(report.turretStockIntersections, [], `完整刀架与毛坯干涉 ${report.point}`);
      assert.ok(report.turretPartsChecked >= 5, '未覆盖完整刀架');
      assert.deepEqual(report.millingResiduals, [], '车床混入铣床主轴');
      assert.equal(report.chuckAxisOffset, 0);
      assert.deepEqual(report.doorEnclosureIntersections, [], `车门与外罩干涉 ${report.point}`);
      assert.ok(report.stockAxisOffset < .01);
      assert.equal(report.chuckGripLength, 54);
      assert.ok(Math.abs(report.chuckJawRadialClearance) < .01);
    }
    const turnStock = await page.evaluate(() => ({
      type: studio.scene.stockMesh.geometry.type,
      geometry: studio.scene.stockMesh.geometry.uuid,
      step: studio.scene.turnProfileStep,
    }));
    assert.equal(turnStock.type, 'LatheGeometry');
    assert.ok(turnStock.step <= .5, `车削轴向采样：${turnStock.step} mm`);
    assert.ok(await page.evaluate(() => studio.scene.inspectMaterialRemoval().stockFitsPath));
    await range('#timeline', 500);
    const turningCut = await page.evaluate(() => studio.scene.inspectMaterialRemoval());
    const turnStats = await page.evaluate(() => ({
      geometry: studio.scene.stockMesh.geometry.uuid,
      radius: studio.scene.turnStockRadius,
      actual: studio.scene.turnProfile.reduce((result, value) => ({
        removed: result.removed + (value < studio.scene.turnStockRadius - 1e-4 ? 1 : 0),
        minimum: Math.min(result.minimum, value),
      }), { removed: 0, minimum: studio.scene.turnStockRadius }),
    }));
    assert.ok(turningCut.removedVertices > 0);
    assert.ok(turningCut.maxDepthMm > 0);
    assert.equal(turnStats.geometry, turnStock.geometry, '车削回放必须复用 LatheGeometry');
    assert.equal(turningCut.removedVertices, turnStats.actual.removed, '车削增量切片数需与轮廓一致');
    assert.ok(Math.abs(turningCut.maxDepthMm - (turnStats.radius - turnStats.actual.minimum)) < 1e-6);
    assert.ok((await page.locator('#program-meta').textContent()).includes('已去料'));
    await page.locator('#reset').click();
    await page.locator('[data-page=cnc]').click();
    assert.equal(await page.locator('.cnc-axis-pad .jog-axis').count(), 2);
    assert.equal(await page.locator('[data-jog=Y]').count(), 0);
    await boot();
    await page.locator('[data-mode=JOG]').click();
    const beforeJog = await page.evaluate(() => studio.state.manualPosition[2]);
    await page.locator('[data-jog=Z][data-direction="1"]').click();
    assert.equal(await page.evaluate(() => studio.state.manualPosition[2]), beforeJog + 1);
    await page.locator('#close-drawer').click();
    await page.locator('[data-open=workpiece]').click();
    assert.equal(await page.locator('#stock-form input').count(), 2);
    await page.locator('#stock-0').fill('100');
    await page.locator('#stock-1').fill('180');
    await page.locator('#stock-form button[type=submit]').click();
    assert.ok((await page.locator('#stock-summary').textContent()).includes('Ø 100 × 180'));
    assert.equal(await page.evaluate(() => studio.scene.stock.children[0].geometry.type), 'LatheGeometry');
    assert.equal(await page.evaluate(() => studio.scene.turnStockLength), 180);
    await page.locator('[data-page=cnc]').click();
    await page.locator('[data-mode=JOG]').click();
    await page.locator('#door-toggle').click();
    await page.waitForFunction(() => studio.scene.doorOpen && studio.scene.axes.doors.children.every(door => Math.abs(door.position.x - door.userData.targetX) < 1));
    assert.deepEqual(await page.evaluate(() => studio.scene.inspectTurnClearance().doorEnclosureIntersections), [], '打开的车门与外罩干涉');
    await page.locator('#close-drawer').click();
    await page.screenshot({ path: path.join(root, 'screenshots/turn-doors-open.png') });
    await page.evaluate(() => studio.scene.setDoorOpen(false));
    await page.waitForFunction(() => !studio.scene.doorOpen && studio.scene.axes.doors.children.every(door => Math.abs(door.position.x - door.userData.targetX) < 1));
    await page.screenshot({ path: path.join(root, 'screenshots/turn-desktop.png') });
    await page.evaluate(() => { studio.loadSystem('mill'); studio.loadSystem('turn'); studio.loadSystem('mill'); document.querySelector('#system').value = 'mill'; });
    await page.waitForFunction(() => studio.state.loaded && studio.state.system === 'mill' && studio.state.points.length === 5803);
    assert.equal(await page.locator('#row-y').isVisible(), true);
    assert.ok(await page.evaluate(() => studio.scene.machine.children.length > 8));
  });
  await check('编辑线性NC，复杂NC保留原文且不给错误预览', async () => {
    await page.locator('#edit-program').click();
    await page.locator('#program-editor').fill('G21G90\nG0X0Y0Z50\nG1X20Y10Z0F100\nM30');
    await page.locator('#apply-program').click();
    assert.equal((await state()).points, 2);
    await page.locator('#edit-program').click();
    const complex = 'G90\nG0X0Y0\nG2X10Y10I5J0\nM30';
    await page.locator('#program-editor').fill(complex);
    await page.locator('#apply-program').click();
    assert.equal((await state()).text, complex);
    assert.equal((await state()).points, 0);
    assert.equal(await page.locator('#play').isDisabled(), true);
    assert.notEqual(await page.locator('#axis-x').textContent(), '—');
    assert.ok(await page.locator('#editor-issue').textContent());
    await close();
  });
  await check('文件导入与导出内容一致', async () => {
    const content = 'G21G90\nG0X0Y0Z20\nG1X40Y10Z2\nM30\n';
    await page.locator('#file-input').setInputFiles({ name: 'UI验证.cnc', mimeType: 'text/plain', buffer: Buffer.from(content) });
    await page.waitForFunction(() => studio.state.name === 'UI验证.cnc');
    assert.equal((await state()).name, 'UI验证.cnc');
    assert.equal((await state()).points, 2);
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#save-program').click();
    const download = await downloadPromise;
    const saved = path.join(root, 'data/test-export.cnc');
    await download.saveAs(saved);
    assert.equal(fs.readFileSync(saved, 'utf8'), content);
  });
  await check('刀具选择、工件尺寸和持久化', async () => {
    await page.locator('[data-page=tools]').click();
    await page.locator('#library-tool').selectOption('2');
    await page.locator('[data-tool="2"]').click();
    assert.ok((await page.locator('#tool-name').textContent()).includes('球头'));
    assert.equal(await page.locator('#tool-id').textContent(), 'T02');
    assert.ok(await page.evaluate(() => studio.scene.tool.children.length >= 5));
    await close();
    await page.locator('[data-open=workpiece]').click();
    await page.locator('#stock-0').fill('160');
    await page.locator('#stock-1').fill('120');
    await page.locator('#stock-2').fill('40');
    await page.locator('#material').selectOption('钢');
    await page.locator('#stock-form button[type=submit]').click();
    assert.ok((await page.locator('#stock-summary').textContent()).includes('钢 · 160 × 120 × 40'));
    await page.reload();
    await page.waitForFunction(() => studio.state.loaded);
    assert.ok((await page.locator('#stock-summary').textContent()).includes('160 × 120 × 40'));
    assert.equal(await page.locator('#tool-id').textContent(), 'T02');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForFunction(() => studio.state.loaded);
  });
  await check('抽屉关闭、键盘与焦点', async () => {
    await boot();
    await page.locator('#help').click();
    assert.equal(await page.locator('#drawer').evaluate(x => x.contains(document.activeElement)), true);
    await close();
    await page.locator('#scene').click({ position: { x: 600, y: 280 } });
    await page.keyboard.press('Space');
    assert.equal((await state()).running, true);
    await page.keyboard.press('Space');
    assert.equal((await state()).running, false);
    await page.keyboard.press('r');
    assert.equal((await state()).progress, 0);
  });
  await check('项目配置JSON可导出与样例可恢复', async () => {
    await page.locator('[data-page=project]').click();
    const promise = page.waitForEvent('download');
    await page.locator('#project-export').click();
    const download = await promise;
    const saved = path.join(root, 'data/test-workspace.json');
    await download.saveAs(saved);
    assert.equal(JSON.parse(fs.readFileSync(saved, 'utf8')).format, 'bo-cnc-workspace');
    await page.locator('#sample-mill').click();
    await page.waitForFunction(() => studio.state.loaded && studio.state.points.length === 5803);
  });
  for (const [width, height] of [[1920, 1080], [1600, 1000], [1440, 900], [1280, 800], [1100, 768], [900, 900], [375, 812]]) {
    await check(`${width}×${height}布局无横向溢出且面板可达`, async () => {
      await page.setViewportSize({ width, height });
      await pause(250);
      const layout = await page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
        return { overflow: document.documentElement.scrollWidth > innerWidth, left: box('.left-column'), tool: box('.tool-panel'), work: box('.workspace'), code: box('.code-window'), leftScroll: document.querySelector('.left-column').scrollHeight - document.querySelector('.left-column').clientHeight };
      });
      assert.equal(layout.overflow, false);
      assert.ok(layout.tool.bottom <= layout.work.bottom + 1);
      assert.ok(layout.code.height >= 85);
      if (width > 1050) assert.ok(layout.leftScroll <= 10);
      await page.screenshot({ path: path.join(root, `screenshots/verified-${width}.png`), fullPage: width <= 1050 });
      await page.locator('[data-page=cnc]').click();
      const panel = await page.evaluate(() => {
        const drawer = document.querySelector('#drawer');
        const body = document.querySelector('#drawer-body');
        return { bounds: drawer.getBoundingClientRect().toJSON(), overflowX: body.scrollWidth > body.clientWidth, scrollableY: body.scrollHeight > body.clientHeight };
      });
      assert.equal(panel.overflowX, false);
      assert.ok(panel.bounds.left >= 0 && panel.bounds.right <= width);
      if (width === 375) {
        assert.equal(panel.scrollableY, true);
        const screenFit = await page.evaluate(() => {
          const screen = document.querySelector('#cnc-screen-content');
          const footer = screen.querySelector('.cnc-screen-footer').getBoundingClientRect();
          return { footerBottom: footer.bottom, screenBottom: screen.getBoundingClientRect().bottom };
        });
        assert.ok(screenFit.footerBottom <= screenFit.screenBottom + 1, '窄屏POS显示器必须完整显示G54、进给和主轴状态');
        const zeroButtons = await page.evaluate(() => ['#cnc-set-zero', '#cnc-zero-relative'].map(selector => {
          const { x, y, width, right } = document.querySelector(selector).getBoundingClientRect();
          return { x, y, width, right };
        }));
        assert.equal(zeroButtons[0].y, zeroButtons[1].y, '窄屏坐标按钮应保持并排且分行显示');
        assert.ok(zeroButtons[0].right <= zeroButtons[1].x, '窄屏坐标按钮不能互相覆盖');
        assert.ok(zeroButtons.every(button => button.width >= 110), '窄屏按钮文字需要可读宽度');
        await page.evaluate(() => document.activeElement.blur());
        await page.screenshot({ path: path.join(root, 'screenshots/cnc-panel-mobile.png') });
        await page.locator('#cnc-cycle-start').scrollIntoViewIfNeeded();
        assert.equal(await page.locator('#cnc-cycle-start').isVisible(), true);
      }
      await close();
    });
  }
  await check('浏览器控制台没有错误', () => assert.deepEqual(errors, []));
  const report = { date: new Date().toISOString(), executor: 'Codex', browser: await browser.version(), results, errors, passed: results.filter(x => x.pass).length, failed: results.filter(x => !x.pass).length };
  fs.writeFileSync(path.join(root, 'data/ui-test-report.json'), JSON.stringify(report, null, 2));
  await browser.close();
  process.exitCode = report.failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
