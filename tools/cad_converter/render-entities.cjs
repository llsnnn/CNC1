// 日期：2026-11-17；执行者：Codex。用实际 GLTFLoader 核验分实体场景。
const { chromium } = require(process.env.BO_PLAYWRIGHT || 'C:/Users/51302/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const ids = process.argv[2] || '2,10,36';
  const view = process.argv[3] || 'iso';
  const browser = await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  try {
    const page = await browser.newPage({viewport:{width:1500,height:1050}});
    page.on('pageerror', error=>console.error('PAGE',error.message));
    await page.goto(process.env.BO_CNC_URL || 'http://127.0.0.1:8766/');
    await page.waitForFunction(()=>window.studio?.state.loaded);
    const report = await page.evaluate(async ({ids,view}) => {
      const THREE=await import('./node_modules/three/build/three.module.js');
      const {GLTFLoader}=await import('./node_modules/three/examples/jsm/loaders/GLTFLoader.js');
      document.querySelector('.studio').style.display='none';
      document.body.style.cssText='margin:0;background:#e8ecee;overflow:hidden';
      const renderer=new THREE.WebGLRenderer({antialias:true});
      renderer.setSize(innerWidth,innerHeight);renderer.setClearColor(0xe8ecee,1);
      renderer.outputColorSpace=THREE.SRGBColorSpace;document.body.append(renderer.domElement);
      const scene=new THREE.Scene();scene.background=new THREE.Color(0xe8ecee);
      scene.add(new THREE.HemisphereLight(0xffffff,0x697781,2));
      const key=new THREE.DirectionalLight(0xffffff,2.3);key.position.set(-1,2,2);scene.add(key);
      const camera=new THREE.PerspectiveCamera(35,innerWidth/innerHeight,.1,30000);
      const {scene:raw}=await new GLTFLoader().loadAsync('./assets/machines/haas/haas.glb');
      const selected=ids==='all'?null:new Set(ids.split(',').map(id=>'entity-'+id.padStart(3,'0')));
      const box=new THREE.Box3();
      const nodes=[];
      for(const node of raw.children){
        node.visible=!selected||selected.has(node.name);
        const bbox=new THREE.Box3().setFromObject(node);
        if(node.visible)box.union(bbox);
        nodes.push({name:node.name,visible:node.visible,boundsCadMm:bbox.min.toArray().concat(bbox.max.toArray())});
      }
      const center=box.getCenter(new THREE.Vector3()),size=box.getSize(new THREE.Vector3());
      const scale=1700/Math.max(size.x,size.y,size.z);
      raw.scale.setScalar(scale);raw.position.copy(center).multiplyScalar(-scale);scene.add(raw);
      const views={iso:[2600,1500,3300],front:[0,500,4300],rear:[0,500,-4300],top:[0,4300,.01],left:[-4300,300,0],right:[4300,300,0]};
      camera.position.fromArray(views[view]||views.iso);camera.lookAt(0,0,0);renderer.render(scene,camera);
      return {ids,view,nodes,selectedBoundsCadMm:box.min.toArray().concat(box.max.toArray()),drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles};
    },{ids,view});
    const suffix=ids.replaceAll(',','-')+'-'+view;
    const prefix=path.resolve('.codex','haas-calibration-render-'+suffix);
    await page.screenshot({path:prefix+'.png'});
    fs.writeFileSync(prefix+'.json',JSON.stringify(report,null,2),'utf8');
    console.log(JSON.stringify({screenshot:prefix+'.png',...report,nodes:report.nodes.length}));
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
