const { chromium } = require('C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');

// 日期：2026-11-19；执行者：Codex。按实际毫米检查圆角刀、球头锥刀和主轴挂点。
(async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:8798/');
    await page.waitForFunction(()=>window.studio?.state.loaded);
    await page.selectOption('#system','five-axis');
    await page.waitForFunction(()=>studio.state.system==='five-axis'&&studio.state.loaded,null,{timeout:120000});
    const result = await page.evaluate(() => {
      const scene = studio.scene;
      const geometries = [
        [7,{shape:'bull',radius:5,cornerRadius:2,cuttingLength:24}],
        [9,{shape:'bull',radius:4,cornerRadius:2,cuttingLength:24}],
        [8,{shape:'taper-ball',radius:7.591717/2,ballRadius:4,taperAngle:3,cuttingLength:24}],
        [10,{shape:'taper-ball',radius:5.693787/2,ballRadius:3,taperAngle:3,cuttingLength:20}],
      ];
      const measurements = [];
      for (const [tool,geometry] of geometries) for (const physicalLength of [0,25,-10]) {
        scene.makeTool(tool,{...geometry,physicalLength});
        scene.setPosition([0,0,50],{A:30,C:45});
        const body = scene.tool.getObjectByName('mill-cutting-body');
        const positions = body.geometry.getAttribute('position');
        let minY=Infinity,maxY=-Infinity,maxRadius=0,maxProfileError=0,finite=true;
        const alpha = 3*Math.PI/180;
        const tangentY = (geometry.ballRadius||0)*(1-Math.sin(alpha));
        const tangentR = (geometry.ballRadius||0)*Math.cos(alpha);
        for(let i=0;i<positions.count;i++) {
          const y=positions.getY(i)*scene.tool.scale.y/2.1;
          const radius=Math.hypot(positions.getX(i),positions.getZ(i))/2.1;
          minY=Math.min(minY,y); maxY=Math.max(maxY,y); maxRadius=Math.max(maxRadius,radius);
          // 两端封口包含半径为零的点，仅对刀刃外轮廓核对解析圆弧或锥面。
          if(radius>1e-5&&y>1e-5&&y<geometry.cuttingLength-1e-5) {
            const expected = geometry.shape==='bull'
              ? y<geometry.cornerRadius ? geometry.radius-geometry.cornerRadius+Math.sqrt(Math.max(0,geometry.cornerRadius**2-(y-geometry.cornerRadius)**2)) : geometry.radius
              : y<tangentY ? Math.sqrt(Math.max(0,geometry.ballRadius**2-(y-geometry.ballRadius)**2)) : tangentR+(y-tangentY)*Math.tan(alpha);
            maxProfileError=Math.max(maxProfileError,Math.abs(radius-expected));
          }
        }
        scene.tool.traverse(object=>{
          if(!object.geometry)return;
          for(const key of ['position','normal']) for(const value of object.geometry.getAttribute(key)?.array||[]) finite &&= Number.isFinite(value);
        });
        measurements.push({tool,physicalLength,shape:scene.tool.userData.shape,profile:body.userData.profile,minY,maxY,maxRadius,maxProfileError,finite,
          mountOffsetY:scene.tool.userData.mountOffsetY,mountGap:scene.inspectModel().mountGap});
      }
      const defaults=[];
      for(const [tool,shape] of [[1,'flat'],[2,'ball']]) {
        scene.makeTool(tool);scene.setPosition([0,0,50],{A:0,C:0});
        defaults.push({tool,shape:scene.tool.userData.shape,hasBody:!!scene.tool.getObjectByName('mill-cutting-body'),hasBall:!!scene.tool.getObjectByName('mill-ball-tip'),mountGap:scene.inspectModel().mountGap});
      }
      return {measurements,defaults};
    });
    for(const m of result.measurements) {
      assert.equal(m.finite,true);
      assert(Math.abs(m.minY)<1e-6);
      assert(Math.abs(m.maxY-m.profile.cuttingLength)<1e-5);
      assert(m.maxProfileError<1e-5);
      assert(Math.abs(m.mountOffsetY-(334+m.physicalLength*2.1))<1e-8);
      assert(m.mountGap<1e-4);
      if(m.shape==='bull') assert(Math.abs(m.maxRadius-m.profile.radius)<1e-5);
    }
    assert.equal(result.defaults[0].shape,'flat');
    assert.equal(result.defaults[0].hasBall,false);
    assert.equal(result.defaults[1].shape,'ball');
    assert.equal(result.defaults[1].hasBall,true);
    for(const m of result.defaults) {assert(m.hasBody);assert(m.mountGap<1e-4);}
    assert.deepEqual(errors,[]);
    fs.writeFileSync('.codex/impeller-tool-check.json',JSON.stringify({date:new Date().toISOString(),...result,errors},null,2),'utf8');
    console.log(JSON.stringify(result));
    console.log('PASS: four impeller cutters at three physical lengths, exact profiles, spindle mounts, flat/ball regression');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
