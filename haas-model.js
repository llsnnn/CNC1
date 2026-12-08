// 日期：2026-11-17；执行者：Codex。只消费离线 CAD 资源和同一控制状态，不解释 NC。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const finiteVector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

export async function readJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.pathname.split('/').at(-1)} 读取失败（HTTP ${response.status}）`);
  try { return await response.json(); }
  catch { throw new Error(`${url.pathname.split('/').at(-1)} 不是有效的模型配置`); }
}

export async function readGeometry(url, expectedHash, onProgress) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`CAD 网格读取失败（HTTP ${response.status}）`);
  const total = Number(response.headers.get('content-length')) || 0;
  const chunks = [];
  let loaded = 0;
  if (response.body) {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); loaded += value.byteLength;
      onProgress({ phase: 'download', loaded, total, ratio: total ? .12 + Math.min(1, loaded / total) * .65 : null });
    }
  } else {
    const value = new Uint8Array(await response.arrayBuffer()); chunks.push(value); loaded = value.byteLength;
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  if (hash !== expectedHash?.toLowerCase()) throw new Error('CAD 网格内容哈希不匹配，请重新转换或恢复配套资源');
  return bytes.buffer;
}

export function disposeObjects(roots, extraMaterials = []) {
  if (!Array.isArray(roots)) roots = [roots];
  const geometries = new Set(), materials = new Set(extraMaterials), textures = new Set();
  for (const root of roots) root.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of (Array.isArray(object.material) ? object.material : [object.material])) {
      if (!material) continue;
      materials.add(material);
    }
  });
  for (const material of materials) for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
  textures.forEach(texture => texture.dispose());
  materials.forEach(material => material.dispose());
  geometries.forEach(geometry => geometry.dispose());
  roots.forEach(root => root.clear());
}

export async function loadCadModel(resource, { modelId = 'haas-mill', onProgress = () => {} } = {}) {
  const base = new URL(resource, import.meta.url);
  onProgress({ phase: 'fetch', ratio: .02, loaded: 0, total: 0 });
  const [config, kinematics] = await Promise.all([readJson(new URL('config.json', base)), readJson(new URL('kinematics.json', base))]);
  if (config.schemaVersion !== 1 || kinematics.schemaVersion !== 1 || config.modelId !== modelId ||
      config.geometry?.units !== 'mm' || kinematics.units !== 'mm' || config.source?.sha256 !== kinematics.sourceSha256 ||
      !finiteVector(kinematics.workAnchorCadMm) || !finiteVector(kinematics.spindleInterfaceCadMm)) {
    throw new Error('CAD 资源单位、版本或几何校准不匹配');
  }
  const axes = config.coordinateSystem?.axesCad;
  if (!axes || !['x', 'y', 'z'].every(axis => finiteVector(axes[axis]))) throw new Error('CAD 缺少完整轴向映射');
  const frame = new THREE.Matrix3().set(...axes.x, ...axes.y, ...axes.z);
  if (Math.abs(frame.determinant() - 1) > 1e-6) throw new Error('CAD 轴向映射不是右手正交坐标系');
  for (const first of ['x', 'y', 'z']) {
    const a = new THREE.Vector3(...axes[first]);
    if (Math.abs(a.length() - 1) > 1e-6) throw new Error('CAD 轴向映射含有重复比例');
    for (const second of ['x', 'y', 'z']) if (first !== second && Math.abs(a.dot(new THREE.Vector3(...axes[second]))) > 1e-6) throw new Error('CAD 轴向映射不正交');
  }
  const bytes = await readGeometry(new URL(config.geometry.file, base), config.geometry.sha256, onProgress);
  onProgress({ phase: 'parse', ratio: .82, loaded: bytes.byteLength, total: bytes.byteLength });
  const gltf = await new GLTFLoader().parseAsync(bytes, base.href);
  const root = new THREE.Group(); root.name = `${modelId}-display`;
  const ownedMaterials = new Set();
  gltf.scene.traverse(object => {
    for (const material of (Array.isArray(object.material) ? object.material : [object.material])) if (material) ownedMaterials.add(material);
  });
  let disposed = false;
  try {
    const source = gltf.scene;
    const nodes = new Map((config.entities || []).map(entity => [entity.id, source.getObjectByName(entity.id)]));
    if (nodes.size !== config.geometry.nodeCount || [...nodes.values()].some(node => !node)) throw new Error('CAD 实体节点不完整，不能保持运动分组');
    const required = [...(kinematics.groups.table || []), ...(kinematics.groups.spindle || [])];
    if (!kinematics.groups.table?.length || !kinematics.groups.spindle?.length || required.some(id => !nodes.has(id))) throw new Error('CAD 缺少已校准的工作台或主轴箱分组');
    const sourceAnchor = new THREE.Vector3(...kinematics.workAnchorCadMm);
    const scale = 2.1, tableSceneY = kinematics.tableSceneY;
    if (!Number.isFinite(tableSceneY)) throw new Error('CAD 台面显示基准无效');
    const xAxis = new THREE.Vector3(...axes.x), yAxis = new THREE.Vector3(...axes.y), zAxis = new THREE.Vector3(...axes.z);
    const rotaryPivot = new THREE.Vector3(...(kinematics.rotaryPivotSceneMm || [0, tableSceneY, 0]));
    // CAD 毫米→机械毫米基变换→Three显示比例。工件偏置和刀补已在控制链处理，不在此重复应用。
    const matrix = new THREE.Matrix4().set(
      scale * xAxis.x, scale * xAxis.y, scale * xAxis.z, -scale * xAxis.dot(sourceAnchor),
      scale * zAxis.x, scale * zAxis.y, scale * zAxis.z, tableSceneY - scale * zAxis.dot(sourceAnchor),
      -scale * yAxis.x, -scale * yAxis.y, -scale * yAxis.z, scale * yAxis.dot(sourceAnchor),
      0, 0, 0, 1,
    );
    const cadPoint = point => new THREE.Vector3(...point).applyMatrix4(matrix);
    source.applyMatrix4(matrix); source.updateMatrixWorld(true);
    const makeGroup = (name, parent = root) => { const group = new THREE.Group(); group.name = name; parent.add(group); return group; };
    const fixed = makeGroup(`${modelId}-fixed`);
    const table = makeGroup(`${modelId}-table-xy`);
    const spindle = makeGroup(`${modelId}-spindle-z`);
    table.userData.rotaryAxes = kinematics.rotaryAxes || {};
    spindle.position.copy(cadPoint(kinematics.spindleInterfaceCadMm));
    spindle.userData.noseY = 0;
    const rotor = makeGroup(`${modelId}-display-spindle-phase`, spindle);
    const magazine = makeGroup(`${modelId}-tool-magazine`);
    const magazineCenter = cadPoint(kinematics.toolMagazineCenterCadMm || kinematics.workAnchorCadMm);
    magazine.position.copy(magazineCenter);
    magazine.userData = {
      axis: new THREE.Vector3(...(kinematics.toolMagazineAxisCad || [1, 0, 0])).normalize(),
      slots: Number(kinematics.toolMagazineSlots) || 21,
      pitch: Number(kinematics.toolMagazinePitchRadians) || (Math.PI * 2 / (Number(kinematics.toolMagazineSlots) || 21)),
    };
    const shell = makeGroup(`${modelId}-enclosure`);
    const doors = makeGroup(`${modelId}-doors`, shell);
    const hidden = makeGroup(`${modelId}-source-demo-hidden`); hidden.visible = false;
    const claimed = new Set();
    const take = (ids, parent) => {
      for (const id of ids || []) {
        const node = nodes.get(id);
        if (!node || claimed.has(id)) throw new Error(`CAD 实体分组冲突或缺失：${id}`);
        parent.attach(node); node.userData.sourceEntity = id; claimed.add(id);
      }
    };
    take(kinematics.groups.table, table);
    take(kinematics.groups.spindle, spindle);
    take(kinematics.groups.rotor, rotor);
    take(kinematics.groups.toolMagazine, magazine);
    take(kinematics.groups.shell, shell);
    take(kinematics.groups.hidden, hidden);
    for (const definition of kinematics.groups.doors || []) {
      const door = makeGroup(definition.id, doors);
      if (![1, -1].includes(definition.direction) || !Number.isFinite(definition.travelMm) || definition.travelMm <= 0) throw new Error('CAD 舱门位移配置无效');
      door.userData = { homeX: 0, targetX: 0, direction: definition.direction, travel: definition.travelMm * scale };
      take(definition.nodes, door);
    }
    take([...nodes.keys()].filter(id => !claimed.has(id)), fixed);
    const materials = new Set(), shellMaterials = new Set();
    const visit = (object, enclosure) => {
      if (!object.isMesh) return;
      object.castShadow = true; object.receiveShadow = true;
      const list = Array.isArray(object.material) ? object.material : [object.material];
      object.material = list.map(material => {
        // GLB 内同色材质可跨实体共享；外罩独立克隆，透明控制不污染台面与头箱。
        const result = enclosure ? material.clone() : material;
        if (enclosure) {
          result.userData.shellOpacity = result.opacity;
          result.userData.shellTransparent = result.transparent;
          shellMaterials.add(result);
        }
        materials.add(result); ownedMaterials.add(result); return result;
      });
      if (!Array.isArray(object.material) || object.material.length === 1) object.material = object.material[0];
    };
    root.traverse(object => visit(object, false));
    // 在静态材质登记后为外罩创建独立所有权，源材质仍由本实例统一释放。
    shell.traverse(object => visit(object, true));
    root.userData = { axes: { table, spindle, rotor, toolMagazine: magazine, doors }, shell, workOriginY: tableSceneY,
      modelId, sourceSha256: config.source.sha256 };
    root.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(root);
    if (bounds.isEmpty() || !bounds.min.toArray().concat(bounds.max.toArray()).every(Number.isFinite)) throw new Error('CAD 网格包围盒无效');
    const capabilities = { realCAD: true, axes: true, spindle: true, sourceRotor: false,
      manufacturerTravelVerified: false, calibration: 'geometry-reference', collision: 'display-aabb-proxies',
      requiresCalibration: modelId === 'dmg75-sinumerik-5x' && kinematics.motionGroupsVerified !== true };
    let lastState;
    const interfacePosition = () => spindle.getWorldPosition(new THREE.Vector3());
    const validateState = state => {
      if (!finiteVector(state.point) || !finiteVector(state.stockDimensions) || state.stockDimensions.some(value => value <= 0) ||
          !state.workOrigin || !Number.isFinite(state.toolMountOffset)) throw new Error('当前刀位、刀具或毛坯状态不能映射到 CAD');
      // 仅按可测台面/头箱代理拒绝主轴箱穿入台面；不编造未提供的厂商轴行程。
      const interfaceY = state.workOrigin.y + state.point[2] * state.scale + state.toolMountOffset;
      if (interfaceY < tableSceneY - .05) throw new Error('当前刀位会使 CAD 显示主轴箱穿入台面，请检查刀位/刀具长度');
    };
    const sync = state => {
      const translation = new THREE.Vector3(-state.point[0] * state.scale, 0, state.point[1] * state.scale);
      const orientation = new THREE.Quaternion();
      for (const [name, definition] of Object.entries(table.userData.rotaryAxes || {})) {
        const angle = Number(state.rotary?.[name.toUpperCase()] ?? state.rotary?.[name] ?? 0);
        if (!Number.isFinite(angle) || !definition.sceneAxis) continue;
        const axis = new THREE.Vector3(
          definition.sceneAxis === 'x' ? 1 : 0,
          definition.sceneAxis === 'y' ? 1 : 0,
          definition.sceneAxis === 'z' ? 1 : 0,
        );
        const radians = THREE.MathUtils.degToRad(angle * (Number(definition.direction) || 1));
        orientation.multiply(new THREE.Quaternion().setFromAxisAngle(axis, radians));
      }
      const rotaryMatrix = new THREE.Matrix4().makeTranslation(
        translation.x + rotaryPivot.x, translation.y + rotaryPivot.y, translation.z + rotaryPivot.z,
      ).multiply(new THREE.Matrix4().makeRotationFromQuaternion(orientation))
        .multiply(new THREE.Matrix4().makeTranslation(-rotaryPivot.x, -rotaryPivot.y, -rotaryPivot.z));
      rotaryMatrix.decompose(table.position, table.quaternion, table.scale);
      table.matrix.copy(rotaryMatrix);
      table.matrixAutoUpdate = false;
      table.matrixWorldNeedsUpdate = true;
      spindle.position.y = state.workOrigin.y + state.point[2] * state.scale + state.toolMountOffset;
      root.updateMatrixWorld(true);
      lastState = state;
    };
    const setDoorOpen = (open, instant = false) => {
      for (const door of doors.children) {
        door.userData.targetX = open ? door.userData.direction * door.userData.travel : 0;
        if (instant) door.position.x = door.userData.targetX;
      }
    };
    const inspectClearance = state => {
      root.updateMatrixWorld(true);
      const tableBox = new THREE.Box3().setFromObject(table), headBox = new THREE.Box3().setFromObject(spindle);
      const toolTipY = state.workOrigin.y + state.point[2] * state.scale;
      const mount = interfacePosition();
      const stockBottom = state.workOrigin.y - state.stockDimensions[2] * state.scale;
      const stockTop = state.workOrigin.y;
      return { method: 'display-aabb-proxies', accurateMachineCollision: false,
        toolMountGap: mount.y - toolTipY - state.toolMountOffset,
        stockTableGap: stockBottom - tableBox.max.y,
        toolTableClearance: toolTipY - tableBox.max.y,
        spindleTableClearance: headBox.min.y - tableBox.max.y,
        spindleStockVerticalClearance: headBox.min.y - stockTop,
        toolTipY, stockTopY: stockTop, sourceRotor: false,
        proxies: { table: tableBox.min.toArray().concat(tableBox.max.toArray()), head: headBox.min.toArray().concat(headBox.max.toArray()) } };
    };
    onProgress({ phase: 'validate', ratio: .93, loaded: bytes.byteLength, total: bytes.byteLength });
    return {
      root, shellMaterials: [...shellMaterials], capabilities, validateState, sync, setDoorOpen,
      setMachineMode(mode) { shell.visible = mode !== 'hidden'; },
      wireframe(enabled) { materials.forEach(material => { material.wireframe = !!enabled; }); },
      validateMotion(points, state) {
        for (const point of points || []) validateState({ ...state, point: point.p || point });
      },
      inspect(state = lastState) {
        const mount = interfacePosition();
        return { sourceSha256: config.source.sha256, sourceEntities: nodes.size,
          coordinateMatrix: matrix.toArray(), tablePosition: table.position.toArray(), spindlePosition: spindle.position.toArray(),
          spindleInterfaceScene: mount.toArray(), tableOriginScene: [table.position.x, tableSceneY, table.position.z],
          mountGap: state ? mount.y - state.workOrigin.y - state.point[2] * state.scale - state.toolMountOffset : null,
          calibration: kinematics.calibration, sourceRotor: false, manufacturerTravelVerified: false,
          toolMagazineSlots: magazine.userData.slots,
          rotary: { ...state?.rotary },
          limitations: kinematics.limitations, collisionProxies: 'measured head/table bounds' };
      },
      inspectClearance,
      dispose() {
        if (disposed) return;
        disposed = true;
        // 只释放此 GLB 实例拥有的资源，不碰 scene 的刀具、毛坯、环境或原模型共享材质。
        disposeObjects([root, gltf.scene], ownedMaterials);
        root.removeFromParent();
      },
    };
  } catch (error) {
    disposeObjects([root, gltf.scene], ownedMaterials);
    throw error;
  }
}

export async function loadHaasModel(resource, options = {}) {
  return loadCadModel(resource, { ...options, modelId: 'haas-mill' });
}
