// 日期：2026-11-19；执行者：Codex。直接测量 NX 实体顶点与实体间变换，单位为场景长度。
const assert = require('node:assert/strict');

async function inspectAssembly(page) {
  return page.evaluate(async () => {
    const { Box3, Vector3 } = await import('three');
    const scene = studio.scene;
    const object = i => {
      const name = 'occ-' + String(i).padStart(3, '0') + '-0';
      const mesh = scene.machine.getObjectByName(name);
      if (!mesh?.isMesh) throw new Error('总装网格未加载 ' + name);
      return mesh;
    };
    const rounded = n => Math.round(n * 1e7) / 1e7;
    const distance = (a, b) => rounded(a.distanceTo(b));
    const worldVertex = (i, idx = 0) => {
      const mesh = object(i);
      return mesh.localToWorld(new Vector3().fromBufferAttribute(mesh.geometry.attributes.position, idx));
    };
    const station = (xyz, A = 0, C = 0) => {
      scene.setPosition(xyz, { A, B: 0, C });
      scene.scene.updateMatrixWorld(true);
    };
    const scale = 2.1;
    const cad = ([x, y, z]) => new Vector3((x - 15) * scale, 28 + (y - 190.1) * scale, (z - 1025) * scale);
    const ref = [...scene.currentPoint];
    const rotary = { ...scene.currentRotary };
    const datum = [0, 0, 50];
    const samples = [];
    try {
      station(datum);
      const base = new Map([11, 126, 127, 131, 141, 157, 166, 178].map(i => [i, worldVertex(i)]));
      const first = scene.inspectModel();
      const envelope = new Box3().setFromObject(object(178));
      // 舱体在安装基准姿态包围刀具工作区。不要把刀柄或运动主轴包括在包围盒计算里。
      for (const name of [...first.roles.shell, ...first.roles.door]) envelope.expandByObject(scene.machine.getObjectByName(name));
      for (const [axis, position, offset] of [
        ['X', [48, 0, 50], [48, 0, 0]], ['Y', [0, -37, 50], [0, 0, 37]],
        ['Z', [0, 0, 104], [0, 54, 0]], ['XYZ', [48, -37, 104], [48, 54, 37]],
      ]) {
        station(position);
        const expected = new Vector3(...offset).multiplyScalar(scale);
        const errors = {};
        for (const i of [11, 126, 127, 131, 141, 157, 166, 178]) {
          const moved = new Vector3();
          if ([131,141,157,166].includes(i)) moved.z = expected.z;
          if ([131,141,157].includes(i)) moved.x = expected.x;
          if ([131,141].includes(i)) moved.y = expected.y;
          errors[i] = distance(worldVertex(i), base.get(i).clone().add(moved));
        }
        // NX occurrence 141 的底端环面公差和刀柄最高一层网格的包围盒完全独立于 inspect().mountGap。
        const noseBox = new Box3().setFromObject(object(141), true);
        const holderBox = new Box3().setFromObject(scene.tool, true);
        const nose = noseBox.getCenter(new Vector3()); nose.y = noseBox.min.y;
        const flange = holderBox.getCenter(new Vector3()); flange.y = holderBox.max.y;
        const tip = scene.tool.getWorldPosition(new Vector3());
        samples.push({ axis, errors, noseGapMm: distance(nose, flange) / scale,
          tipInside: envelope.containsPoint(tip), spindleInside: envelope.containsPoint(nose) });
      }
      station(datum);
      const X = new Vector3(1,0,0), Y = new Vector3(0,1,0);
      const pivotA = cad([0,260.1,955]), pivotC = cad([15,190.1,1025]);
      const radians = n => Math.PI * n / 180;
      const turn = (v, pivot, axis, degrees) => v.clone().sub(pivot).applyAxisAngle(axis, radians(degrees)).add(pivot);
      const baselinePlate = worldVertex(126, 1), initialA = worldVertex(127, 1);
      const fixture = new Vector3(57,28,74), rotarySamples = [];
      for (const [A,C] of [[0,47],[28,0],[28,47],[-25,-70],[0,0]]) {
        station(datum, A, C);
        const expected = v => turn(turn(v,pivotC,Y,C),pivotA,X,A);
        rotarySamples.push({ A,C, errors: {
          plate: distance(worldVertex(126, 1), expected(baselinePlate)),
          cradle: distance(worldVertex(127, 1), turn(initialA,pivotA,X,A)),
          spindle: distance(worldVertex(141), base.get(141)),
          enclosure: distance(worldVertex(178), base.get(178)),
          fixture: distance(scene.stock.localToWorld(fixture.clone()), expected(fixture)),
          path: distance(scene.path.localToWorld(fixture.clone()), expected(fixture)),
        }});
      }
      return { triangles: first.triangles, sourceEntities: first.sourceEntities, motion: first.motion, samples, rotarySamples };
    } finally { station(ref, rotary.A, rotary.C); }
  });
}

function assertAssembly(data) {
  assert.ok(data.triangles > 237700, '新总装应比旧 237700 三角形模型更精细');
  assert.equal(data.motion?.toolCarrier, 'spindle', '刀具挂点应由配置连接到主轴运动组');
  assert.equal(data.motion?.workCarrier, 'table', '工件挂点应由配置连接到 C 轴台面运动组');
  assert.ok(data.motion.groups.some(group => group.id === 'spindle' && group.mountDatum === 'spindleInterface'));
  assert.ok(data.motion.groups.some(group => group.id === 'aBody' && group.mountDatum === 'aPivot'));
  assert.ok(data.motion.groups.some(group => group.id === 'cPlate' && group.mountDatum === 'cPivot'));
  for (const item of data.samples) {
    for (const [id, err] of Object.entries(item.errors)) assert.ok(err < 1e-4, `${item.axis} 轴移动时 NX 实体 ${id} 误差 ${err}`);
    assert.ok(item.noseGapMm < 0.15, `${item.axis} 主轴底面与刀柄顶面错开 ${item.noseGapMm} mm`);
    assert.ok(item.tipInside && item.spindleInside, `${item.axis} 主轴或刀具越出机壳`);
  }
  for (const item of data.rotarySamples) {
    for (const [role, error] of Object.entries(item.errors))
      assert.ok(error < 1e-4, `A${item.A} C${item.C} ${role} 世界坐标误差 ${error}`);
  }
}

async function doorState(page) {
  return page.evaluate(async () => {
    const { Vector3 } = await import('three');
    const s = studio.scene;
    const mesh = s.machine.getObjectByName('occ-011-0');
    const v = new Vector3().fromBufferAttribute(mesh.geometry.attributes.position, 0);
    return { angle: s.inspectModel().doorAngleDeg, vertex: mesh.localToWorld(v).toArray() };
  });
}

function assertDoor(closed, open, restored) {
  assert.ok(Math.abs(open.angle - 55) < .05, '舱门预览应开到 55°');
  const [x,y,z] = closed.vertex, q = 55*Math.PI/180;
  // 门轨圆柱在 NX 根坐标的轴心为 (-10, 0, 605)，竖直转轴平行场景 +Y。
  const px = (-10-15)*2.1, pz = (605-1025)*2.1;
  const expected = [px+(x-px)*Math.cos(q)+(z-pz)*Math.sin(q), y,
    pz-(x-px)*Math.sin(q)+(z-pz)*Math.cos(q)];
  assert.ok(Math.hypot(...expected.map((n,i)=>n-open.vertex[i])) < 2, '舱门实体未绕 CAD 转轴到达期望位置');
  assert.ok(Math.hypot(...closed.vertex.map((n,i)=>n-restored.vertex[i])) < 2, '关闭后舱门未回到总装位置');
}

module.exports = { inspectAssembly, assertAssembly, doorState, assertDoor };
