// 将 NX 总装的已安装实体挂到滑座、转台和门的轴线上。所有长度输入均为 mm。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { readJson, readGeometry, disposeObjects } from './haas-model.js';
import { interpolateDmg75Pose } from './dmg75-kinematics.js';
import { getMachineModel, validateMachineDefinition } from './machine-models.js';

const vector = array => new THREE.Vector3().fromArray(array);
const radians = THREE.MathUtils.degToRad;

export async function loadDmg75Model(resource, { modelId = 'dmg75-sinumerik-5x', onProgress = () => {}, scale, tableTop } = {}) {
  const base = new URL(resource, import.meta.url);
  onProgress({ phase: 'fetch', ratio: .02 });
  const cfg = await readJson(new URL('assembly.json', base));
  const model = getMachineModel(modelId);
  if (cfg.modelId !== modelId || model?.adapter !== 'dmu-assembly') throw new Error('机床模型与 NX 总装不匹配');
  const checked = validateMachineDefinition(model);
  if (!checked.valid) throw new Error(checked.errors.join('；'));
  const motion = model.definition.motion;
  const bytes = await readGeometry(new URL(cfg.geometry.file, base), cfg.geometry.sha256, onProgress);
  onProgress({ phase: 'parse', ratio: .82, loaded: bytes.byteLength, total: bytes.byteLength });
  const { scene: source } = await new GLTFLoader().parseAsync(bytes, base.href);
  const root = new THREE.Group(), materials = new Set(), shellMaterials = new Set();
  root.name = 'DMU75-NX';
  try {
    const basis = new THREE.Matrix4().set(
      ...cfg.axesCad.x, 0, ...cfg.axesCad.z, 0, ...cfg.axesCad.y.map(v => -v), 0, 0, 0, 0, 1);
    const cad = new THREE.Matrix4().makeTranslation(0, tableTop, 0)
      .multiply(basis).multiply(new THREE.Matrix4().makeScale(scale, scale, scale))
      .multiply(new THREE.Matrix4().makeTranslation(...cfg.workAnchorCadMm.map(v => -v)));
    const scenePoint = array => vector(array).applyMatrix4(cad);
    const sceneAxis = array => vector(array).transformDirection(basis);
    const aPivot = scenePoint(cfg.aPivotCadMm), cPivot = scenePoint(cfg.cPivotCadMm);
    const rotaryDirections = Object.fromEntries(model.definition.axes.filter(axis => axis.type === 'rotary').map(axis => {
      const direction = cfg[axis.directionDatum];
      if (!Array.isArray(direction) || direction.length !== 3 || !direction.every(Number.isFinite) || Math.hypot(...direction) < 1e-9) {
        throw new Error('DMU 总装缺少有效的回转轴方向 ' + axis.directionDatum);
      }
      return [axis.name, sceneAxis(direction)];
    }));
    const { A: aAxis, C: cAxis } = rotaryDirections;
    const nose = scenePoint(cfg.spindleInterfaceCadMm);
    const group = (name, parent = root, position) => {
      const part = new THREE.Group();
      part.name = name;
      if (position) part.position.copy(position);
      parent.add(part);
      return part;
    };
    const fixed = group('fixed'), shell = group('enclosure');
    const doors = group('2999631-ASM-doors', shell);
    const door = group('2999631-ASM', doors, scenePoint(cfg.doorPivotCadMm));
    const doorAxis = sceneAxis(cfg.doorAxisCad);
    // 已安装的绝对基点来自同一 CAD 变换。工件框保留零姿态单位矩阵以驱动毛坯与刀路。
    const zero = new THREE.Vector3();
    const datumPoints = { origin: zero, spindleInterface: nose, aPivot, cPivot };
    const datums = {};
    const joints = {}, axes = { doors };
    for (const node of motion.groups) {
      const parentDatum = node.parent === null ? zero : datums[node.parent];
      if (!parentDatum) throw new Error('DMU 运动组父基准未定义 ' + node.parent);
      const datum = node.mountDatum ? datumPoints[node.mountDatum] : parentDatum;
      if (!datum) throw new Error('DMU 运动组安装基准未定义 ' + node.mountDatum);
      const mounted = group(node.sceneName || node.id, node.parent === null ? root : axes[node.parent], datum.clone().sub(parentDatum));
      datums[node.id] = datum;
      axes[node.id] = mounted;
      for (const axis of node.axes) joints[axis] = mounted;
    }
    const table = axes[motion.workCarrier], spindle = axes[motion.toolCarrier];
    const groups = { ...axes, fixed, shell, door };
    source.applyMatrix4(cad);
    source.updateMatrixWorld(true);
    const seen = new Set(), sourceMeshes = [];
    source.traverse(obj => { if (obj.isMesh) sourceMeshes.push(obj); });
    const shellClones = new Map();
    for (const [role, names] of Object.entries(cfg.groups)) {
      if (!names.length) continue;
      if (!groups[role]) throw new Error('DMU 总装包含未绑定的机构 ' + role);
      for (const name of names) {
        const node = source.getObjectByName(name);
        if (!node || seen.has(node)) throw new Error('DMU 总装实例缺失或重复 ' + name);
        groups[role].attach(node);
        seen.add(node);
        node.userData.sourceEntity = name;
        node.userData.motionRole = role;
        node.traverse(mesh => {
          if (!mesh.isMesh) return;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          const register = material => {
            materials.add(material);
            if (role !== 'shell' && role !== 'door') return material;
            if (!shellClones.has(material)) {
              const clone = material.clone();
              clone.userData.shellOpacity = clone.opacity;
              clone.userData.shellTransparent = clone.transparent;
              shellClones.set(material, clone);
              shellMaterials.add(clone);
            }
            return shellClones.get(material);
          };
          mesh.material = Array.isArray(mesh.material) ? mesh.material.map(register) : register(mesh.material);
        });
      }
    }
    for (const role of ['door', 'spindle', 'rotor', 'aBody', 'cPlate']) {
      if (!cfg.groups[role]?.length) throw new Error('DMU 总装缺少运动部件 ' + role);
    }
    if (sourceMeshes.some(mesh => source.getObjectById(mesh.id))) throw new Error('DMU 总装含未分配的实体');
    root.userData = { axes, shell, workOriginY: tableTop };
    const capabilities = { realCAD: true, axes: true, sourceRotor: true, manufacturerTravelVerified: false,
      calibration: 'NX-assembly', requiresCalibration: true, collision: 'display-proxies' };
    // 导轨端面和滑块外缘来自同一个 NX 装配。只量几何支承范围，不推测电气软限位。
    const extent = (role, part, axis) => {
      const bodies = cfg.bodies.filter(body => cfg.groups[role].includes(body.node) && body.part === part);
      if (!bodies.length) throw new Error('DMU 装配缺少导轨或滑块 ' + part);
      return [Math.min(...bodies.map(body => body.nxBoundsCadMm[axis])), Math.max(...bodies.map(body => body.nxBoundsCadMm[axis + 3]))];
    };
    const travel = (rail, truck, movingRail = false) => movingRail
      ? [truck[1] - rail[1], truck[0] - rail[0]] : [rail[0] - truck[0], rail[1] - truck[1]];
    const support = [
      travel(extent('ySlide','2893167_SCHIENE_X-ACHSE',0), extent('xSlide','2637086_WAGEN_45_DUMMY',0)),
      travel(extent('fixed','2637088_SCHIENE_1625',2), extent('ySlide','2637086_WAGEN_45_DUMMY',2)),
      travel(extent('zSlide','2637089_SCHIENE_1152-5',1), extent('xSlide','2637089_WAGEN_45-D_DUMMY',1), true),
    ];
    const validateState = state => {
      if (!state.point?.every(Number.isFinite) || !state.workOrigin || !Number.isFinite(state.toolMountOffset))
        throw new Error('DMU 当前刀位或毛坯基准无效');
      const displacement = [state.point[0] - nose.x / scale, -state.point[1] - nose.z / scale,
        state.point[2] + (state.workOrigin.y + state.toolMountOffset + (state.toolLift || 0) - nose.y) / scale];
      support.forEach(([min,max], i) => {
        if (displacement[i] < min - 0.001 || displacement[i] > max + 0.001)
          throw new Error('DMU ' + 'XYZ'[i] + ' 指令会使滑块离开总装导轨，请核对坐标及刀长');
      });
    };
    const sync = state => {
      // 轴组、显示方向和接口基准均取自机床配置。
      for (const axis of model.definition.axes) {
        const joint = joints[axis.name];
        if (axis.type === 'linear') {
          const component = axis.sceneComponent;
          const datum = datumPoints[axis.positionDatum];
          const coordinate = 'XYZ'.indexOf(axis.name);
          let target = state.point[coordinate] * scale * axis.sceneDirection;
          if (axis.name === 'Z') target += state.workOrigin.y + state.toolMountOffset + (state.toolLift || 0);
          joint.position[component] = target - datum[component];
          continue;
        }
        joint.quaternion.setFromAxisAngle(rotaryDirections[axis.name], radians(state.rotary?.[axis.name] || 0));
      }
      table.updateWorldMatrix(true, false);
      spindle.updateWorldMatrix(true, false);
    };
    const nosePosition = () => spindle.getWorldPosition(new THREE.Vector3());
    const toolTip = state => nosePosition().addScaledVector(new THREE.Vector3(0, 1, 0), -state.toolMountOffset);
    const tableCenter = () => cPivot.clone().applyMatrix4(table.matrixWorld);
    // 将世界刀尖位置换算为台面局部坐标。
    const workLocal = (point, rotary) => point.clone()
      .sub(aPivot).applyAxisAngle(aAxis, -radians(rotary?.A || 0)).add(aPivot)
      .sub(cPivot).applyAxisAngle(cAxis, -radians(rotary?.C || 0)).add(cPivot);
    let doorAngle = 0, doorTarget = 0;
    const applyDoor = angle => { doorAngle = angle; door.quaternion.setFromAxisAngle(doorAxis, angle); };
    const inspectClearance = state => {
      const center = tableCenter(), tip = toolTip(state);
      const stockBase = new THREE.Vector3(0, state.workOrigin.y - state.stockDimensions[2] * scale, 0).applyMatrix4(table.matrixWorld);
      return { method: 'NX-assembly-datums', accurateMachineCollision: false,
        stockTableGap: stockBase.distanceTo(center), toolTipY: tip.y, stockTopY: state.workOrigin.clone().applyMatrix4(table.matrixWorld).y,
        spindleTableClearance: nosePosition().y - center.y, sourceRotor: true };
    };
    const cadMeshes = roles => roles.flatMap(role => cfg.groups[role].flatMap(name => {
      const meshes = [];
      root.getObjectByName(name).traverse(object => { if (object.isMesh) meshes.push(object); });
      return meshes;
    }));
    const spindleMeshes = cadMeshes(['spindle']), tableMeshes = cadMeshes(['aBody', 'cPlate']);
    const partByOccurrence = new Map(cfg.bodies.map(body => [body.node, body.part]));
    onProgress({ phase: 'validate', ratio: .94, loaded: bytes.byteLength, total: bytes.byteLength });
    return {
      root, capabilities, shellMaterials: [...shellMaterials], sync, validateState, toolTip, workLocal,
      tableFrame: table, inspectClearance,
      async inspectCadInterference(fixtureMeshes = []) {
        const { inspectCadPairs } = await import('./cad-interference.js');
        const result = inspectCadPairs(spindleMeshes, [...tableMeshes, ...fixtureMeshes]);
        for (const pair of [...result.contacts, ...result.uncertain]) {
          pair.firstPart = partByOccurrence.get(pair.first) || pair.first;
          pair.secondPart = partByOccurrence.get(pair.second) || pair.second.replace(/^fixture-box-(\d+)$/, '矩形夹具 $1');
        }
        return result;
      },
      fixturePivotOffsetMm(workOrigin) {
        // 工件顶面到 C 轴基点、再到 A 轴基点的折线长度覆盖嵌套两轴的偏心。
        return (workOrigin.distanceTo(cPivot) + cPivot.distanceTo(aPivot)) / scale;
      },
      setMachineMode(mode) { shell.visible = mode !== 'hidden'; },
      setDoorOpen(open, instant = false) {
        doorTarget = open ? radians(cfg.doorOpenDegrees) : 0;
        if (instant) applyDoor(doorTarget);
      },
      animateDoors(dt) {
        if (doorAngle === doorTarget) return false;
        const next = THREE.MathUtils.damp(doorAngle, doorTarget, 7, dt);
        applyDoor(Math.abs(next - doorTarget) < 1e-4 ? doorTarget : next);
        return true;
      },
      wireframe(enabled) { for (const mat of [...materials, ...shellMaterials]) mat.wireframe = enabled; },
      validateMotion(points, state) {
        const validatePoint = (point, source) => validateState({ ...state, point,
          toolMountOffset: Number.isFinite(source.toolLength) ? 334 + source.toolLength * scale : state.toolMountOffset,
          toolLift: source.toolChange ? 96 : 0 });
        for (let index = 0; index < points.length; index++) {
          const last = points[index], first = points[Math.max(0, index - 1)];
          if (!last.workSegment || index === 0) { validatePoint(last.p || last, last); continue; }
          const rotary = axis => Math.abs((last.rotary?.[axis] || 0) - (first.rotary?.[axis] || 0));
          const linear = Math.hypot(...(last.p || last).map((value, axis) => value - (first.p || first)[axis]));
          const steps = Math.max(1, Math.ceil(Math.max(rotary('A'), rotary('C')) / 2), Math.ceil(linear / 5));
          for (let step = 0; step <= steps; step++) {
            const pose = interpolateDmg75Pose(first, last, step / steps);
            validatePoint(pose.point, last);
          }
        }
      },
      inspect(state) {
        const mount = nosePosition();
        const holder = state.toolMountScene;
        return { sourceEntities: seen.size, calibration: 'NX-assembly', roles: cfg.groups,
          motion: { groups: motion.groups, toolCarrier: motion.toolCarrier, workCarrier: motion.workCarrier },
          coordinateMatrix: cad.toArray(), spindleInterfaceScene: mount.toArray(), tableOriginScene: tableCenter().toArray(),
          mountGap: holder ? mount.distanceTo(holder) : null, doorAngleDeg: THREE.MathUtils.radToDeg(doorAngle),
          toolMagazineSlots: null, manufacturerTravelVerified: false };
      },
      dispose() { disposeObjects([root, source], materials); root.removeFromParent(); },
    };
  } catch (error) {
    disposeObjects([root, source], materials);
    throw error;
  }
}
