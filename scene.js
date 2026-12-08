import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { getMachineKinematics, getMachineModel, originalModelId } from './machine-models.js';
import { SparseVoxelStock } from './sparse-voxel.js';
import { probeVoxelGpu, prepareVoxelGpuBatch, cutVoxelGpu } from './voxel-gpu.js';
import { cutNativeVoxel, newNativeVoxelRun, probeNativeVoxel, retireNativeVoxelRun, validateNativeVoxelDelta } from './native-voxel.js';
import { millCutterContour, millCutterRadiusAt, resolveMillAssembly, resolveMillCutter } from './mill-cutter.js';
import { inspectHeightFieldToolStock, inspectToolStockContacts } from './tool-collision.js';
import { inspectTurningProfileContact, turningSweepMayReachStock } from './turn-collision.js';
import { CUSTOM_STOCK_SHAPE } from './custom-stock.js';
import { axialMeshSections, inspectFixtureContacts, inspectLinearFixtureSweep, normalizeFixtureBoxes, prepareFixtureBoxes } from './fixture-collision.js';

// 场景接收NC线性几何点，并用有限分辨率展示切削结果。
const MODEL_SCALE = 2.1;
const MILL_TOOL_CHANGE_LIFT = 96;
export const MILL_TOOL_CHANGE_LIFT_MM = MILL_TOOL_CHANGE_LIFT / MODEL_SCALE;
const MILL_TABLE_TOP = 28;
// 常用毛坯使用0.4 mm高度场；超大毛坯按面积自适应放宽采样以控制顶点数。
const MILL_SURFACE_MIN_CELL_MM = 0.4;
const MILL_SURFACE_MAX_VERTICES = 220_000;
const TURN_PROFILE_STEP_MM = 0.5;
const LATHE_SEGMENTS = 128;

function millToolRadius(number, radius) {
  return Number.isFinite(Number(radius)) && Number(radius) !== 0 ? Math.abs(Number(radius)) : ([5, 3, 6][number - 1] || 5);
}

function cuttingBounds(points, axes) {
  const bounds = Object.fromEntries(axes.map(axis => [axis, [Infinity, -Infinity]]));
  let found = false;
  for (let index = 1; index < points.length; index++) {
    if (points[index].rapid) continue;
    found = true;
    const first = points[index - 1].p, last = points[index].p;
    for (let axis = 0; axis < axes.length; axis++) {
      const range = bounds[axes[axis]];
      range[0] = Math.min(range[0], first[axis], last[axis]);
      range[1] = Math.max(range[1], first[axis], last[axis]);
    }
  }
  return found ? bounds : null;
}
export class MachineScene {
  constructor(container) {
    this.container = container;
    this.scene = new THREE.Scene();
    // 不透明画布避免滚动面板与桌面 WebGL 透明缓冲反复合成。
    this.scene.background = new THREE.Color(0xe8ecee);
    this.renderer = new THREE.WebGLRenderer({ alpha: false, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0xe8ecee, 1);
    this.viewportSize = new THREE.Vector2();
    this.renderPending = true;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(35, 1, 1, 16000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = .09;
    this.controls.minDistance = 700;
    this.controls.maxDistance = 16000;
    this.controls.maxPolarAngle = Math.PI * .86;
    this.controls.addEventListener('change', () => this.invalidate());

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const environment = new RoomEnvironment();
    this.environment = pmrem.fromScene(environment, .04);
    this.scene.environment = this.environment.texture;
    environment.dispose();
    pmrem.dispose();
    this.scene.add(new THREE.HemisphereLight(0xf7fbff, 0x687681, 1.5));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(-1000, 2400, 1900);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -1800, right: 1800, top: 1800, bottom: -1800, near: 10, far: 6500 });
    key.shadow.bias = -.0005;
    key.shadow.normalBias = 1.2;
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xd7e5f1, .9);
    fill.position.set(1600, 700, -1400);
    this.scene.add(fill);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(15000, 15000), new THREE.ShadowMaterial({ color: 0x526574, opacity: .18 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -820;
    ground.receiveShadow = true;
    this.scene.add(ground);
    this.ground = ground;
    this.grid = new THREE.GridHelper(5200, 52, 0x9baab4, 0xc9d2d8);
    this.grid.position.y = -818;
    this.grid.material.transparent = true;
    this.grid.material.opacity = .18;
    this.scene.add(this.grid);
    this.axesHelper = new THREE.AxesHelper(260);
    this.axesHelper.position.set(-700, -810, 560);
    this.axesHelper.visible = false;
    this.scene.add(this.axesHelper);

    this.materials = {
      enamel: new THREE.MeshStandardMaterial({ color: 0xcbd5db, metalness: .35, roughness: .28 }),
      light: new THREE.MeshStandardMaterial({ color: 0xe8edef, metalness: .22, roughness: .3 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x303b42, metalness: .48, roughness: .32 }),
      steel: new THREE.MeshStandardMaterial({ color: 0x89969e, metalness: .86, roughness: .24 }),
      rail: new THREE.MeshStandardMaterial({ color: 0x58656d, metalness: .72, roughness: .26 }),
      accent: new THREE.MeshStandardMaterial({ color: 0xb84242, metalness: .24, roughness: .3 }),
      glass: new THREE.MeshPhysicalMaterial({ color: 0x91b8c4, metalness: .04, roughness: .12, transparent: true, opacity: .22, transmission: .28, thickness: 2, side: THREE.DoubleSide }),
      rubber: new THREE.MeshStandardMaterial({ color: 0x20272b, roughness: .82 }),
      stock: new THREE.MeshStandardMaterial({ color: 0xb6c2c8, metalness: .72, roughness: .34 }),
      // 黄色切削部与银灰毛坯区分，降低金属高光以保留正面颜色。
      cutter: new THREE.MeshStandardMaterial({ color: 0xffc928, metalness: .28, roughness: .42, emissive: 0x493000, emissiveIntensity: .12 }),
      insert: new THREE.MeshStandardMaterial({ color: 0xffcf24, metalness: .28, roughness: .42, emissive: 0x493000, emissiveIntensity: .12 }),
    };
    this.voxelMaterial = this.materials.stock.clone();
    this.voxelMaterial.color.set(0x87949a);
    this.voxelMaterial.metalness = .22;
    this.voxelMaterial.roughness = .58;
    this.voxelMaterial.vertexColors = true;
    this.machineMaterials = new Map(Object.values(this.materials).map(material => [material, material.clone()]));
    this.machine = new THREE.Group();
    this.stock = new THREE.Group();
    this.tool = new THREE.Group();
    this.path = new THREE.Group();
    this.measurement = new THREE.Group();
    this.coolantJet = new THREE.Group();
    this.coolantJet.visible = false;
    const jetMaterial = new THREE.LineBasicMaterial({ color: 0x32a8d5, transparent: true, opacity: .88 });
    for (const offset of [-9, 0, 9]) {
      const jet = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(offset + 14, 48, 34), new THREE.Vector3(offset + 7, 23, 18), new THREE.Vector3(offset, 2, 0),
      ]), jetMaterial);
      this.coolantJet.add(jet);
    }
    this.coolantDrops = Array.from({ length: 16 }, () => {
      const drop = new THREE.Mesh(new THREE.SphereGeometry(2.4, 6, 4), new THREE.MeshBasicMaterial({ color: 0x50c8f0, transparent: true, opacity: .8 }));
      this.coolantJet.add(drop);
      return drop;
    });
    this.workLight = new THREE.PointLight(0xe6f6ff, 0, 1800);
    this.workLight.position.set(0, 920, 520);
    this.chipMaterial = new THREE.MeshStandardMaterial({ color: 0xd6a95d, metalness: .72, roughness: .28, emissive: 0x493014, emissiveIntensity: .3 });
    this.chipGeometry = new THREE.TetrahedronGeometry(4, 0);
    this.chips = Array.from({ length: 28 }, () => {
      const chip = new THREE.Mesh(this.chipGeometry, this.chipMaterial);
      chip.visible = false;
      this.scene.add(chip);
      return { mesh: chip, velocity: new THREE.Vector3(), age: 0, lifetime: 0 };
    });
    this.chipCursor = 0;
    this.scene.add(this.machine, this.stock, this.tool, this.path, this.measurement, this.coolantJet, this.workLight);
    this.shellMaterials = [];
    this.measureScale = 2.1;
    this.system = 'mill';
    this.machineMode = 'solid';
    this.doorOpen = false;
    this.spindleRunning = false;
    this.spindleRpm = 800;
    this.spindleDirection = 1;
    this.coolantOn = false;
    this.workLightOn = false;
    this.cuttingActive = false;
    this.cuttingActivity = false;
    this.controllerFrame = null;
    this.coolantPhase = 0;
    this.view = 'iso';
    this.modelId = null;
    this.modelAdapter = null;
    // 五轴姿态与 XYZ 刀尖位置分开保存，旧三轴模型只消费 point。
    this.currentRotary = { A: 0, B: 0, C: 0 };
    this.modelInstances = new Map();
    this.modelRequest = 0;
    this.modelLoading = false;
    this.voxelMode = false;
    this.voxelStock = null;
    this.voxelGroup = null;
    this.voxelMeshes = new Map();
    this.voxelBaselineGeometries = new Map();
    this.voxelBaselineBuilding = false;
    this.voxelBaselineReady = false;
    this.voxelStaged = new Map();
    this.voxelChangedMeshes = new Set();
    this.voxelDisplayedRemoved = 0;
    this.voxelDisplayedProgress = 0;
    this.voxelMeshBudget = 12;
    this.voxelSegmentBudget = 96;
    this.voxelCutBudgetMs = 5;
    this.voxelMeshBudgetMs = 3;
    this.voxelLastCutMs = 0;
    this.voxelLastMeshMs = 0;
    this.voxelTargetProgress = 0;
    this.voxelGpu = null;
    this.wireframeEnabled = false;
    this.mountedTool = 1;
    this.toolChange = { active: false, phase: 'idle', progress: 0, fromTool: 1, toTool: 1,
      mountedTool: 1, paused: false, offsetY: 0, lift: MILL_TOOL_CHANGE_LIFT, elapsed: 0, duration: 1.8,
      swapped: false, history: [] };
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.fit();
    this.resize();
    let previousTime;
    // 执行、机械动画、相机与绘制共享同一帧；静止时保留最后画面，不重复提交GPU合成。
    this.renderer.setAnimationLoop(time => {
      const delta = previousTime === undefined ? 0 : Math.max(0, Math.min((time - previousTime) / 1000, .25));
      previousTime = time;
      this.onFrame?.(time);
      const moving = this.animateMachine(delta);
      this.controls.update();
      if (moving || this.renderPending) this.render();
    });
  }

  invalidate() { this.renderPending = true; }

  render() {
    this.renderPending = false;
    const trace = this.voxelTrace;
    const started = trace && performance.now();
    this.renderer.render(this.scene, this.camera);
    trace?.add('render-submit', started, { ...trace.displayed, frame: this.renderer.info.render.frame,
      displayedProgress: this.voxelDisplayedProgress, displayedRemoved: this.voxelDisplayedRemoved });
  }

  animateMachine(delta) {
    let moving = this.animateToolChange(delta);
    moving ||= this.spindleRunning && this.spindleRpm > 0;
    // 高转速按连续压缩的视觉转速显示，避免刀刃在相邻帧采到同一相位。面板仍显示实际指令转速。
    const fiveAxis = this.system === 'five-axis';
    const visualHz = fiveAxis ? -2.5 * this.spindleRpm / (this.spindleRpm + 900) : this.spindleRpm / 60 * .13;
    const angularSpeed = delta * Math.PI * 2 * visualHz * this.spindleDirection;
    if (this.spindleRunning && this.axes?.rotor) this.axes.rotor.rotation.y += angularSpeed;
    if (this.spindleRunning && this.axes?.chuck) this.axes.chuck.rotation.x += angularSpeed;
    if (this.spindleRunning && this.system === 'turn') this.stock.rotation.x += angularSpeed;
    if (this.spindleRunning && this.system !== 'turn')
      this.tool.rotation.y = fiveAxis && this.axes?.rotor ? this.axes.rotor.rotation.y : this.tool.rotation.y + angularSpeed;
    if (this.modelAdapter?.animateDoors) {
      if (this.modelAdapter.animateDoors(delta)) moving = true;
    } else for (const door of this.axes?.doors?.children || []) {
      const target = door.userData.targetX ?? door.userData.homeX;
      if (Math.abs(door.position.x - target) > .01) {
        door.position.x = THREE.MathUtils.damp(door.position.x, target, 7, delta);
        moving = true;
      } else if (door.position.x !== target) { door.position.x = target; moving = true; }
    }
    this.coolantPhase = (this.coolantPhase + delta * (this.cuttingActive ? 2.8 : 1.5)) % 1;
    for (let index = 0; index < this.coolantDrops.length; index++) {
      const phase = (this.coolantPhase + index / this.coolantDrops.length) % 1;
      const drop = this.coolantDrops[index];
      drop.position.set((phase - .5) * 14, 48 - phase * 43, 34 - phase * 34);
      drop.visible = this.coolantOn;
    }
    moving ||= this.coolantOn;
    for (const chip of this.chips) {
      if (!chip.mesh.visible) continue;
      moving = true;
      chip.age += delta;
      if (chip.age >= chip.lifetime) { chip.mesh.visible = false; continue; }
      chip.velocity.y -= delta * 380;
      chip.mesh.position.addScaledVector(chip.velocity, delta);
      chip.mesh.rotation.x += delta * 16;
      chip.mesh.rotation.z += delta * 21;
      chip.mesh.scale.setScalar(1 - chip.age / chip.lifetime * .45);
    }
    return moving;
  }

  spawnChips(count = 2) {
    if (!this.cuttingActive || !this.tool.visible) return;
    this.machine.updateMatrixWorld(true);
    const tip = this.tool.localToWorld(new THREE.Vector3());
    for (let index = 0; index < count; index++) {
      const chip = this.chips[this.chipCursor++ % this.chips.length];
      chip.age = 0;
      chip.lifetime = .24 + Math.random() * .18;
      chip.mesh.position.copy(tip).add(new THREE.Vector3((Math.random() - .5) * 12, 4 + Math.random() * 7, (Math.random() - .5) * 12));
      chip.mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
      chip.mesh.scale.setScalar(.65 + Math.random() * .7);
      chip.velocity.set((Math.random() - .5) * 90, 45 + Math.random() * 90, (Math.random() - .5) * 90);
      chip.mesh.visible = true;
    }
  }

  resize() {
    const { width, height } = this.container.getBoundingClientRect();
    if (!width || !height) return;
    // setSize 即使尺寸相同也会清空 canvas，只有真正变化时才重建缓冲。
    this.renderer.getSize(this.viewportSize);
    if (this.viewportSize.x !== width || this.viewportSize.y !== height) {
      this.renderer.setSize(width, height, false);
      this.invalidate();
    }
    this.camera.aspect = width / height;
    this.camera.clearViewOffset();
    if (this.controllerFrame) {
      if (!this.controllerToolFocus) {
        const target = this.controllerFrame.target.clone();
        const fit = Math.max(1, this.controllerFrame.aspect / this.camera.aspect);
        const direction = this.controllerFrame.position.clone().sub(target).multiplyScalar(fit);
        this.camera.position.copy(target).add(direction);
        this.controls.target.copy(target);
        const damping = this.controls.enableDamping;
        this.controls.enableDamping = false;
        this.controls.update();
        this.controls.enableDamping = damping;
      }
    }
    this.camera.updateProjectionMatrix();
    // 布局变化后同一回调内补齐新画面，避免把清空的缓冲交给 Qt 合成。
    this.controls.update();
    if (this.renderPending) this.render();
  }

  clear(group) {
    this.invalidate();
    for (const child of [...group.children]) {
      child.traverse(object => {
        object.geometry?.dispose();
        if (object.isLine || object.isLineSegments) object.material?.dispose();
        if (object.userData.ownedMaterial) object.material.dispose();
      });
      group.remove(child);
    }
  }

  mesh(geometry, material, group, position = [0, 0, 0], { shell = false, castShadow = true } = {}) {
    this.invalidate();
    let surface = group === this.stock || group === this.tool ? material : this.machineMaterials.get(material) || material;
    if (shell) {
      surface = material.clone();
      surface.userData.shellOpacity = material.opacity;
      surface.userData.shellTransparent = material.transparent;
      this.shellMaterials.push(surface);
    }
    const result = new THREE.Mesh(geometry, surface);
    result.position.set(...position);
    result.castShadow = castShadow;
    result.receiveShadow = true;
    group.add(result);
    return result;
  }

  box(group, position, size, material, options = {}) {
    const radius = options.radius || 0;
    const geometry = radius
      ? new RoundedBoxGeometry(size[0], size[1], size[2], 3, Math.min(radius, ...size.map(value => value / 3)))
      : new THREE.BoxGeometry(...size);
    return this.mesh(geometry, material, group, position, options);
  }

  cylinder(group, position, radiusTop, radiusBottom, height, material, radialSegments = 40, rotation = [0, 0, 0]) {
    const result = this.mesh(new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments), material, group, position);
    result.rotation.set(...rotation);
    return result;
  }

  bolts(group, points, radius = 6) {
    const geometry = new THREE.SphereGeometry(radius, 10, 8);
    const instances = new THREE.InstancedMesh(geometry, this.machineMaterials.get(this.materials.steel), points.length);
    const matrix = new THREE.Matrix4();
    points.forEach(([x, y, z], index) => {
      matrix.makeTranslation(x, y, z);
      instances.setMatrixAt(index, matrix);
    });
    instances.instanceMatrix.needsUpdate = true;
    instances.castShadow = true;
    group.add(instances);
    return instances;
  }

  buildMill(group) {
    const shell = new THREE.Group();
    const table = new THREE.Group();
    const spindle = new THREE.Group();
    const doors = new THREE.Group();
    spindle.name = 'mill-spindle';
    group.add(shell, table, spindle, doors);

    this.box(group, [0, -690, 0], [1700, 240, 1300], this.materials.dark, { radius: 34 });
    this.box(group, [0, -550, 0], [1480, 90, 1130], this.materials.enamel, { radius: 22 });
    for (const x of [-590, 590]) {
      this.box(group, [x, -760, 0], [300, 80, 900], this.materials.rubber, { radius: 18 });
      this.box(group, [x, -712, 0], [150, 18, 680], this.materials.rail);
    }
    for (const x of [-660, 660]) {
      this.box(shell, [x, 275, -70], [128, 1850, 1030], this.materials.enamel, { radius: 20, shell: true });
      this.box(shell, [x, 20, 435], [132, 1060, 112], this.materials.dark, { radius: 10, shell: true });
      this.box(shell, [x, 35, -20], [134, 720, 520], this.materials.light, { radius: 8, shell: true });
      for (let y = -275; y <= 300; y += 32) this.box(shell, [x * 1.008, y, -22], [4, 3, 420], this.materials.steel, { shell: true, castShadow: false });
    }
    this.box(shell, [0, 1165, -80], [1430, 130, 1040], this.materials.dark, { radius: 18, shell: true });
    const roof = this.box(shell, [0, 1220, -80], [1510, 34, 1110], this.materials.enamel, { radius: 12, shell: true });
    roof.name = 'machine-roof';
    this.box(shell, [0, -470, -70], [1390, 145, 1050], this.materials.enamel, { radius: 16, shell: true });
    this.box(shell, [0, 400, -585], [1290, 1500, 90], this.materials.light, { radius: 14, shell: true });
    this.box(shell, [0, 95, -532], [1000, 10, 9], this.materials.accent, { shell: true });
    for (const x of [-490, 0, 490]) {
      this.box(shell, [x, 1150, -365], [240, 16, 260], this.materials.dark, { radius: 10, shell: true });
      this.box(shell, [x, 1142, -365], [180, 4, 205], this.materials.rail, { shell: true });
    }

    for (const x of [-315, 315]) {
      const door = new THREE.Group();
      doors.add(door);
      this.box(door, [0, 30, 500], [610, 1040, 28], this.materials.dark, { radius: 14, shell: true });
      this.box(door, [0, 30, 518], [540, 765, 8], this.materials.glass, { shell: true, castShadow: false });
      this.box(door, [-286, 30, 525], [16, 1030, 23], this.materials.steel, { shell: true });
      this.box(door, [286, 30, 525], [16, 1030, 23], this.materials.steel, { shell: true });
      this.box(door, [0, 545, 525], [588, 18, 22], this.materials.steel, { shell: true });
      this.box(door, [0, -485, 525], [588, 18, 22], this.materials.steel, { shell: true });
      this.box(door, [x < 0 ? 270 : -270, 20, 544], [18, 130, 16], this.materials.accent, { radius: 7, shell: true });
      door.position.x = x;
      door.userData.homeX = x;
    }
    this.box(shell, [0, -458, 480], [1440, 66, 60], this.materials.rail, { shell: true });
    this.box(shell, [0, 576, 482], [1440, 70, 55], this.materials.rail, { shell: true });

    this.box(group, [0, -188, -25], [1270, 230, 950], this.materials.dark, { radius: 26 });
    for (const x of [-500, -300, -100, 100, 300, 500]) this.box(group, [x, -182, -25], [20, 175, 870], this.materials.steel);
    this.box(table, [0, -55, 0], [1090, 122, 810], this.materials.enamel, { radius: 16 });
    this.box(table, [0, 13, 0], [1170, 30, 850], this.materials.steel, { radius: 8 });
    for (let z = -365; z <= 365; z += 105) this.box(table, [0, 31, z], [1040, 8, 6], this.materials.rail);
    this.box(table, [0, -146, 0], [1120, 50, 910], this.materials.dark, { radius: 12 });
    for (const x of [-500, 500]) {
      this.box(table, [x, -105, 0], [44, 70, 930], this.materials.accent, { radius: 6 });
      this.box(table, [x, -65, 0], [22, 32, 900], this.materials.steel);
    }
    this.bolts(table, Array.from({ length: 24 }, (_, i) => [-520 + (i % 6) * 208, 30, -380 + Math.floor(i / 6) * 254]));

    for (const x of [-198, 198]) {
      this.box(group, [x, 152, -288], [25, 710, 38], this.materials.rail, { radius: 8 });
      for (let y = -160; y < 490; y += 42) this.box(group, [x, y, -263], [11, 15, 12], this.materials.steel);
      this.box(group, [x, 150, -228], [72, 590, 24], this.materials.rubber, { radius: 10 });
    }
    this.box(spindle, [0, 280, -155], [550, 355, 390], this.materials.enamel, { radius: 36 });
    this.box(spindle, [0, 350, 48], [410, 210, 42], this.materials.light, { radius: 12 });
    this.box(spindle, [0, 474, -148], [410, 54, 390], this.materials.dark, { radius: 13 });
    this.box(spindle, [0, 505, -145], [315, 12, 345], this.materials.accent, { radius: 5 });
    for (const x of [-150, 150]) this.box(spindle, [x, 116, 18], [80, 150, 350], this.materials.dark, { radius: 22 });
    for (const z of [-155, 155]) this.box(spindle, [0, 116, z], [220, 150, 50], this.materials.dark, { radius: 18 });
    const rotor = new THREE.Group();
    rotor.name = 'mill-spindle-rotor';
    spindle.add(rotor);
    this.cylinder(rotor, [0, 38, 0], 88, 92, 98, this.materials.steel, 64);
    this.cylinder(rotor, [0, -24, 0], 47, 51, 38, this.materials.rail, 64);
    this.cylinder(rotor, [0, -49, 0], 35, 35, 16, this.materials.accent, 64);
    this.box(rotor, [34, -24, 0], [8, 18, 12], this.materials.light);
    for (const x of [-245, 245]) this.box(spindle, [x, 275, 55], [38, 310, 52], this.materials.dark, { radius: 7 });

    const cabinet = new THREE.Group();
    group.add(cabinet);
    this.box(cabinet, [848, -265, 210], [310, 620, 610], this.materials.enamel, { radius: 26 });
    this.box(cabinet, [848, -35, 520], [278, 300, 22], this.materials.dark, { radius: 18 });
    this.box(cabinet, [848, -24, 536], [238, 210, 8], this.materials.glass, { castShadow: false });
    this.box(cabinet, [848, -232, 532], [250, 20, 22], this.materials.steel);
    for (let i = 0; i < 8; i++) this.box(cabinet, [848, -475 + i * 18, 520], [150, 5, 9], this.materials.rail);
    this.cylinder(cabinet, [964, -342, 540], 18, 18, 15, this.materials.accent, 24, [Math.PI / 2, 0, 0]);
    this.box(cabinet, [848, -612, 214], [320, 18, 618], this.materials.dark, { radius: 8 });

    spindle.userData.noseY = -57;
    group.userData.axes = { table, spindle, rotor, doors };
    group.userData.shell = shell;
    group.userData.roof = roof;
    group.userData.workOriginY = 13;
  }

  buildTurn(group) {
    const shell = new THREE.Group();
    const chuck = new THREE.Group();
    const turret = new THREE.Group();
    const doors = new THREE.Group();
    chuck.name = 'lathe-chuck';
    turret.name = 'lathe-turret';
    chuck.position.y = 62;
    group.add(shell, chuck, turret, doors);

    this.box(group, [0, -430, 0], [1900, 240, 1280], this.materials.dark, { radius: 34 });
    this.box(group, [0, -286, 0], [1720, 58, 1120], this.materials.enamel, { radius: 18 });
    this.box(group, [0, -216, -50], [1740, 95, 970], this.materials.rail, { radius: 12 });
    this.box(group, [0, -160, -140], [1650, 52, 580], this.materials.steel, { radius: 8 });
    for (const z of [-350, 350]) {
      this.box(group, [0, -126, z], [1670, 30, 60], this.materials.rail, { radius: 9 });
      this.box(group, [0, -96, z], [1600, 22, 20], this.materials.steel);
    }
    for (const x of [-710, 710]) {
      this.box(group, [x, -634, 0], [300, 76, 900], this.materials.rubber, { radius: 18 });
      this.box(group, [x, -590, 0], [180, 18, 690], this.materials.rail);
    }

    this.box(group, [-625, 45, 0], [500, 570, 790], this.materials.enamel, { radius: 45 });
    this.box(group, [-625, 80, 404], [390, 460, 34], this.materials.light, { radius: 18 });
    this.box(group, [-625, 78, 428], [305, 300, 10], this.materials.dark, { radius: 12 });
    this.cylinder(chuck, [-364, 0, 0], 255, 280, 210, this.materials.dark, 72, [0, 0, Math.PI / 2]);
    this.cylinder(chuck, [-244, 0, 0], 213, 213, 54, this.materials.steel, 72, [0, 0, Math.PI / 2]);
    this.cylinder(chuck, [-205, 0, 0], 173, 186, 25, this.materials.dark, 72, [0, 0, Math.PI / 2]);
    this.cylinder(chuck, [-188, 0, 0], 148, 148, 12, this.materials.accent, 72, [0, 0, Math.PI / 2]);
    chuck.userData.jaws = [];
    for (let index = 0; index < 3; index++) {
      const angle = index * Math.PI * 2 / 3;
      const jaw = new THREE.Group();
      chuck.add(jaw);
      this.box(jaw, [-177, 108, 0], [116, 48, 58], this.materials.steel, { radius: 8 });
      this.box(jaw, [-141, 144, 0], [48, 42, 34], this.materials.dark, { radius: 5 });
      jaw.rotation.x = angle;
      jaw.userData.angle = angle;
      chuck.userData.jaws.push(jaw);
    }
    for (let i = 0; i < 12; i++) {
      const angle = i * Math.PI / 6;
      this.cylinder(chuck, [-192, Math.sin(angle) * 166, Math.cos(angle) * 166], 7, 7, 12, this.materials.insert, 12, [0, 0, Math.PI / 2]);
    }

    this.box(group, [0, -74, -484], [1750, 1000, 70], this.materials.enamel, { radius: 18 });
    this.box(group, [0, -72, -445], [1430, 820, 8], this.materials.dark);
    this.box(shell, [-855, -40, 402], [72, 900, 76], this.materials.light, { radius: 12, shell: true });
    this.box(shell, [855, -40, 402], [72, 900, 76], this.materials.light, { radius: 12, shell: true });
    this.box(shell, [0, 465, 402], [1750, 72, 76], this.materials.light, { radius: 12, shell: true });
    this.box(shell, [0, -505, 402], [1750, 88, 76], this.materials.light, { radius: 12, shell: true });
    for (const x of [-845, 845]) this.box(shell, [x, -30, 25], [78, 1050, 930], this.materials.enamel, { radius: 18, shell: true });
    this.box(shell, [0, 475, 12], [1730, 82, 910], this.materials.dark, { radius: 18, shell: true });
    this.box(shell, [0, -530, 15], [1730, 90, 910], this.materials.enamel, { radius: 18, shell: true });
    this.box(shell, [0, 90, 466], [1640, 12, 10], this.materials.accent, { shell: true });
    for (const x of [-404, 404]) {
      const door = new THREE.Group();
      doors.add(door);
      this.box(door, [0, 0, 520], [748, 870, 28], this.materials.dark, { radius: 13, shell: true });
      this.box(door, [0, 20, 538], [650, 632, 8], this.materials.glass, { shell: true, castShadow: false });
      this.box(door, [0, 454, 539], [726, 18, 22], this.materials.steel, { shell: true });
      this.box(door, [0, -444, 539], [726, 18, 22], this.materials.steel, { shell: true });
      this.box(door, [x < 0 ? 350 : -350, 0, 539], [16, 850, 20], this.materials.steel, { shell: true });
      this.box(door, [x < 0 ? 350 : -350, 20, 558], [18, 110, 16], this.materials.accent, { shell: true });
      door.position.x = x;
      door.userData.homeX = x;
      door.userData.targetX = x;
    }
    this.box(group, [785, 95, -15], [340, 680, 560], this.materials.enamel, { radius: 28 });
    this.box(group, [785, 155, 271], [300, 350, 20], this.materials.dark, { radius: 16 });
    this.box(group, [785, 174, 287], [250, 270, 7], this.materials.glass, { castShadow: false });
    this.cylinder(group, [785, -58, 300], 20, 20, 16, this.materials.accent, 24, [Math.PI / 2, 0, 0]);

    for (const x of [-710, 710]) {
      this.box(group, [x, -12, -124], [170, 490, 460], this.materials.dark, { radius: 18 });
      this.box(group, [x, -4, -116], [112, 396, 24], this.materials.steel, { radius: 9 });
    }
    // 车刀与刀架共用刀尖局部原点；刀杆向操作者一侧伸入刀座，轴向位于切削刃后方。
    this.box(turret, [180, -190, 240], [360, 90, 300], this.materials.dark, { radius: 18 }).name = 'lathe-carriage-base';
    this.box(turret, [150, -126, 220], [300, 42, 220], this.materials.enamel, { radius: 12 }).name = 'lathe-cross-slide';
    this.cylinder(turret, [80, -65, 185], 80, 90, 90, this.materials.steel, 8).name = 'lathe-indexing-turret';
    const toolSeat = this.box(turret, [32, -28, 144], [110, 32, 74], this.materials.dark, { radius: 7 });
    toolSeat.name = 'lathe-tool-seat';
    this.bolts(turret, [[62, -17, 190], [102, -17, 190], [102, -17, 230], [62, -17, 230]], 5).name = 'lathe-turret-fasteners';

    turret.userData.toolSeat = toolSeat;
    group.userData.axes = { chuck, turret, doors };
    group.userData.shell = shell;
    group.userData.stockOriginX = 300;
    group.userData.chuckAxisY = 62;
    group.userData.chuckFaceX = -182;
  }

  async load(system) {
    this.cancelModelSwitch();
    this.cancelToolChange();
    // 车刀属于刀塔子树，释放任何装配前先迁回场景，保持原有资源所有权。
    this.scene.add(this.tool);
    this.releaseModelInstances();
    this.system = system;
    this.controllerFrame = null;
    this.cuttingActive = false;
    this.cuttingActivity = false;
    this.stock.position.set(0, 0, 0);
    this.stock.rotation.set(0, 0, 0);
    this.stock.matrixAutoUpdate = true;
    this.path.matrixAutoUpdate = true;
    this.camera.clearViewOffset();
    this.doorOpen = false;
    // 切换前先把车刀移出旧刀架，避免旧装配清理时连带销毁仍在复用的刀具组。
    this.scene.add(this.tool);
    this.clear(this.tool);
    this.scene.remove(this.machine);
    this.machine = new THREE.Group();
    this.machine.name = 'active-machine-model';
    this.clearVoxelDisplay();
    this.clear(this.stock);
    this.clear(this.path);
    this.shellMaterials.forEach(material => material.dispose());
    this.shellMaterials = [];
    this.axes = null;
    this.machine.userData = {};
    this.stockMesh = null;
    this.voxelMode = false;
    this.voxelStock = null;
    this.voxelGroup = null;
    this.voxelMeshes = new Map();
    this.voxelBaselineGeometries = new Map();
    this.voxelBaselineBuilding = false;
    this.voxelBaselineReady = false;
    this.voxelTargetProgress = 0;
    this.millTopMesh = null;
    this.millWallsMesh = null;
    this.millBottomMesh = null;
    this.millTopGeometry = null;
    this.millSurface = null;
    this.turnProfile = null;
    this.turnToolHolder = null;
    this.currentPoint = null;
    this.currentRotary = { A: 0, B: 0, C: 0 };
    this.scene.add(this.machine);
    if (system !== 'turn') this.buildMill(this.machine);
    else this.buildTurn(this.machine);
    this.axes = this.machine.userData.axes;
    this.shell = this.machine.userData.shell;
    this.machineMode = 'solid';
    // SINUMERIK 五轴先用原始铣床根节点完成状态初始化，再由上层恢复 DMG75 CAD 实例。
    this.modelId = system === 'five-axis' ? 'mill-original' : originalModelId(system);
    this.modelInstances.set(this.modelId, { root: this.machine, shellMaterials: this.shellMaterials, adapter: null });
    this.updateModelFloor();
    this.makeStock(system !== 'turn' ? [120, 100, 30] : [80, 160]);
    this.makeTool(1);
    this.setMachineMode(this.machineMode);
    this.fit();
    return true;
  }

  cancelModelSwitch() {
    this.modelRequest++;
    this.modelLoading = false;
  }

  releaseModelInstance(instance) {
    if (instance.adapter) instance.adapter.dispose();
    else {
      this.clear(instance.root);
      instance.shellMaterials.forEach(material => material.dispose());
    }
    instance.root.removeFromParent();
  }

  releaseModelInstances() {
    for (const instance of this.modelInstances.values()) this.releaseModelInstance(instance);
    this.shellMaterials = [];
    this.modelAdapter = null;
    this.modelInstances.clear();
  }

  modelSyncState() {
    return {
      point: [...(this.currentPoint || [0, 0, 0])],
      rotary: { ...this.currentRotary },
      stockDimensions: [...(this.stockDimensions || [120, 100, 30])],
      stockBounds: this.stockBounds,
      workOrigin: this.workOrigin?.clone(),
      toolMountOffset: this.tool.userData.mountOffsetY || 334,
      toolLift: this.toolChange?.offsetY || 0,
      doorOpen: this.doorOpen,
      spindleRunning: this.spindleRunning,
      spindleRpm: this.spindleRpm,
      scale: MODEL_SCALE,
    };
  }

  async switchModel(id, { onProgress = () => {}, canCommit = () => true } = {}) {
    const model = getMachineModel(id);
    if (!model || !model.systems.includes(this.system)) throw new Error('该机床模型与当前控制系统不兼容');
    if (this.modelSwitchGuard?.() === false) throw new Error('请先结束当前运动或待继续的循环，再切换机床模型');
    const request = ++this.modelRequest;
    const system = this.system;
    if (id === this.modelId) { this.modelLoading = false; return { id, changed: false }; }
    this.modelLoading = true;
    let candidate = this.modelInstances.get(id);
    const cached = !!candidate;
    const currentRequest = () => request === this.modelRequest && system === this.system;
    const progress = event => {
      if (!currentRequest()) return;
      try { onProgress(event); } catch { /* 进度观察者不能中断已经准备好的装配提交。 */ }
    };
    try {
      if (!candidate) {
        if (model.adapter !== 'original') {
          const load = model.adapter === 'dmu-assembly'
            ? (await import('./dmg75-model.js')).loadDmg75Model : (await import('./haas-model.js')).loadCadModel;
          const adapter = await load(model.resource, { modelId: model.id, onProgress: progress, scale: MODEL_SCALE, tableTop: MILL_TABLE_TOP });
          candidate = { root: adapter.root, adapter, shellMaterials: adapter.shellMaterials };
        } else {
          const root = new THREE.Group();
          const previousShellMaterials = this.shellMaterials;
          this.shellMaterials = [];
          try {
            if (system !== 'turn') this.buildMill(root); else this.buildTurn(root);
            candidate = { root, adapter: null, shellMaterials: this.shellMaterials };
          } finally { this.shellMaterials = previousShellMaterials; }
        }
      }
      if (!currentRequest() || !canCommit()) {
        if (!cached) this.releaseModelInstance(candidate);
        return { id: this.modelId, changed: false, cancelled: true };
      }
      candidate.adapter?.validateState(this.modelSyncState());
      candidate.adapter?.sync(this.modelSyncState());
      candidate.adapter?.setDoorOpen(this.doorOpen, true);
      if (!candidate.adapter) {
        const axes = candidate.root.userData.axes;
        const point = this.currentPoint || [0, 0, 0];
        if (system !== 'turn') {
          axes.table.position.set(-point[0] * MODEL_SCALE, 0, point[1] * MODEL_SCALE);
          axes.spindle.position.y = this.workOrigin.y + point[2] * MODEL_SCALE + this.tool.userData.mountOffsetY - axes.spindle.userData.noseY;
        }
        for (const door of axes.doors?.children || []) {
          const direction = door.userData.homeX < 0 ? -1 : 1;
          door.userData.targetX = door.userData.homeX + (this.doorOpen ? direction * 880 : 0);
          door.position.x = door.userData.targetX;
        }
      }
      if (candidate.root.userData.axes?.rotor && this.axes?.rotor) candidate.root.userData.axes.rotor.rotation.y = this.axes.rotor.rotation.y;
      progress({ phase: 'prepare', ratio: .96, loaded: 0, total: 0 });
      // 使用现有灯光/环境预编译，成功前仍显示当前装配。
      if (!cached) await this.renderer.compileAsync(candidate.root, this.camera, this.scene);
      if (!currentRequest() || !canCommit() || this.modelSwitchGuard?.() === false) {
        if (!cached) this.releaseModelInstance(candidate);
        return { id: this.modelId, changed: false, cancelled: true };
      }
      candidate.adapter?.validateState(this.modelSyncState());
      const before = new THREE.Box3().setFromObject(this.machine);
      const visible = this.machine.visible;
      const old = {
        root: this.machine, adapter: this.modelAdapter, shellMaterials: this.shellMaterials,
        axes: this.axes, shell: this.shell, id: this.modelId,
        position: this.camera.position.clone(), target: this.controls.target.clone(),
        controllerFrame: this.controllerFrame ? {
          position: this.controllerFrame.position.clone(),
          target: this.controllerFrame.target.clone(),
          view: this.controllerFrame.view,
          machineMode: this.controllerFrame.machineMode,
          aspect: this.controllerFrame.aspect,
        } : null,
        floor: this.ground.position.y, grid: this.grid.position.y, helper: this.axesHelper.position.y,
      };
      try {
        this.scene.remove(old.root);
        this.machine = candidate.root;
        this.machine.visible = visible;
        this.modelAdapter = candidate.adapter;
        this.shellMaterials = candidate.shellMaterials;
        this.axes = this.machine.userData.axes;
        this.shell = this.machine.userData.shell;
        this.scene.add(this.machine);
        this.modelId = id;
        this.setMachineMode(this.machineMode);
        this.wireframe(this.wireframeEnabled);
        this.setPosition(this.currentPoint || [0, 0, 0]);
        this.setDoorOpen(this.doorOpen);
        this.updateModelFloor();
        if (candidate.adapter?.tableFrame) {
          this.fit(this.view || 'iso');
          if (this.cutPoints?.length) this.setPath(this.cutPoints, { preserveMaterial: true });
        } else this.reframeModel(before, new THREE.Box3().setFromObject(this.machine));
        this.invalidate();
      } catch (error) {
        this.scene.remove(candidate.root);
        this.machine = old.root;
        this.modelAdapter = old.adapter;
        this.shellMaterials = old.shellMaterials;
        this.axes = old.axes;
        this.shell = old.shell;
        this.modelId = old.id;
        this.camera.position.copy(old.position);
        this.controls.target.copy(old.target);
        this.controllerFrame = old.controllerFrame ? {
          position: old.controllerFrame.position.clone(),
          target: old.controllerFrame.target.clone(),
          view: old.controllerFrame.view,
          machineMode: old.controllerFrame.machineMode,
          aspect: old.controllerFrame.aspect,
        } : null;
        this.ground.position.y = old.floor;
        this.grid.position.y = old.grid;
        this.axesHelper.position.y = old.helper;
        this.scene.add(old.root);
        this.setMachineMode(this.machineMode);
        this.wireframe(this.wireframeEnabled);
        this.invalidate();
        throw error;
      }
      this.modelInstances.set(id, candidate);
      progress({ phase: 'ready', ratio: 1, loaded: 1, total: 1 });
      return { id, changed: true };
    } catch (error) {
      if (candidate && !cached && this.modelId !== id) this.releaseModelInstance(candidate);
      if (!currentRequest()) return { id: this.modelId, changed: false, cancelled: true };
      throw error;
    } finally {
      if (currentRequest()) this.modelLoading = false;
    }
  }

  updateModelFloor() {
    const floor = this.modelAdapter ? new THREE.Box3().setFromObject(this.machine).min.y - 12 : -820;
    this.ground.position.y = floor;
    this.grid.position.y = floor + 2;
    this.axesHelper.position.y = floor + 10;
  }

  reframeModel(before, after) {
    if (this.controllerToolFocus || before.isEmpty() || after.isEmpty()) return;
    const oldCenter = before.getCenter(new THREE.Vector3());
    const newCenter = after.getCenter(new THREE.Vector3());
    const ratio = after.getSize(new THREE.Vector3()).length() / Math.max(1, before.getSize(new THREE.Vector3()).length());
    const reframe = (position, target) => {
      const nextTarget = target.clone().sub(oldCenter).multiplyScalar(ratio).add(newCenter);
      position.sub(target).multiplyScalar(ratio).add(nextTarget);
      target.copy(nextTarget);
    };
    reframe(this.camera.position, this.controls.target);
    if (this.controllerFrame) reframe(this.controllerFrame.position, this.controllerFrame.target);
    this.controls.update();
    this.camera.updateMatrixWorld(true);
  }

  inspectModel() {
    const model = getMachineModel(this.modelId);
    this.scene.updateMatrixWorld(true);
    let meshes = 0, triangles = 0;
    this.machine.traverse(object => {
      if (!object.isMesh) return;
      meshes++;
      const count = (object.geometry.index?.count || object.geometry.getAttribute('position')?.count || 0) / 3;
      triangles += count * (object.isInstancedMesh ? object.count : 1);
    });
    const tip = this.tool.getWorldPosition(new THREE.Vector3());
    const localTip = this.stock.worldToLocal(tip.clone());
    const cleanZero = value => Math.abs(value) < 1e-10 ? 0 : value;
    const relativeTip = this.system !== 'turn' && this.workOrigin
      ? [cleanZero(localTip.x / MODEL_SCALE), cleanZero(-localTip.z / MODEL_SCALE), cleanZero((localTip.y - this.workOrigin.y) / MODEL_SCALE)]
      : this.currentPoint;
    return {
      id: this.modelId, name: model?.name, system: this.system, loading: this.modelLoading,
      capabilities: { ...model?.capabilities, ...this.modelAdapter?.capabilities },
      meshes, triangles, cachedInstances: this.modelInstances.size,
      point: this.currentPoint && [...this.currentPoint], relativeTip,
      ...this.modelAdapter?.inspect({ ...this.modelSyncState(),
        toolMountScene: this.tool.localToWorld(new THREE.Vector3(0, 334, 0)) }),
    };
  }

  validateModelMotion(points) {
    try { this.modelAdapter?.validateMotion(points, this.modelSyncState()); return null; }
    catch (error) { return error.message; }
  }

  prepareCustomStock(mesh, options) {
    const [width, length, depth] = mesh.dimensions;
    const stock = new SparseVoxelStock({ width, length, depth, shape: CUSTOM_STOCK_SHAPE, mesh,
      resolution: options.voxelResolutionMm, chunkSize: options.voxelChunkSize,
      smoothNormals: options.voxelDisplaySmooth !== false });
    if (!stock.materialVoxels) throw new Error('当前体素尺寸未采到 STL 内部材料，请减小体素尺寸。');
    return stock;
  }

  makeStock(dimensions = this.system !== 'turn' ? [120, 100, 30] : [80, 160], points = [], options = {}, preparedCustomStock = null) {
    const fixtures = this.system === 'turn' ? [] : normalizeFixtureBoxes(options.fixtureBoxes);
    const cylinder = this.system !== 'turn' && options.shape === 'cylinder';
    const meshStock = this.system === 'five-axis' && ['impeller-preform', CUSTOM_STOCK_SHAPE].includes(options.shape);
    if (meshStock && !options.stockMesh) throw new Error('缺少毛坯三角网格');
    if (cylinder && Math.abs(dimensions[0] - dimensions[1]) > 1e-6) throw new Error('圆柱毛坯的 X、Y 尺寸须为相同直径');
    if (meshStock && options.shape === CUSTOM_STOCK_SHAPE && !options.sweepOnly) {
      // 工作区已在切换前计算基准占用。面板直接应用毛坯时，在此完成同一检查。
      preparedCustomStock ??= this.prepareCustomStock(options.stockMesh, options);
    }
    this.clearVoxelDisplay();
    this.clear(this.stock);
    this.fixtureBoxes = prepareFixtureBoxes(fixtures);
    this.voxelStock = null;
    this.voxelGroup = null;
    this.voxelMeshes = new Map();
    this.voxelBaselineGeometries = new Map();
    this.voxelBaselineBuilding = false;
    this.voxelBaselineReady = false;
    this.stock.position.set(0, 0, 0);
    this.stock.rotation.set(0, 0, 0);
    this.stockMesh = null;
    this.millTopMesh = null;
    this.millWallsMesh = null;
    this.millBottomMesh = null;
    this.millTopGeometry = null;
    this.millSurface = null;
    this.stockDimensions = [...dimensions];
    this.stockShape = meshStock ? options.shape : this.system === 'turn' || cylinder ? 'cylinder' : 'box';
    this.stockSweepOnly = !!options.sweepOnly;
    this.voxelMode = this.system !== 'turn' && !this.stockSweepOnly &&
      (options.voxelMode === 'sparse' || Number.isFinite(Number(options.voxelResolutionMm)));
    this.voxelMeshBudget = Number.isFinite(Number(options.voxelMeshBudget)) ? Math.max(1, Math.floor(options.voxelMeshBudget)) : 12;
    this.voxelSegmentBudget = Number.isFinite(Number(options.voxelSegmentBudget)) ? Math.max(1, Math.floor(options.voxelSegmentBudget)) : 96;
    this.voxelCutBudgetMs = Number.isFinite(Number(options.voxelCutBudgetMs)) ? Math.max(1, Number(options.voxelCutBudgetMs)) : 5;
    this.voxelMeshBudgetMs = Number.isFinite(Number(options.voxelMeshBudgetMs)) ? Math.max(1, Number(options.voxelMeshBudgetMs)) : 3;
    this.cutPoints = null;
    this.cutTool = null;
    this.cutProgress = 0;
    this.cutIndex = 0;
    this.cutT = 0;
    this.voxelTargetProgress = 0;
    const native = ['native-cpu', 'native-cuda'].includes(options.voxelBackend) ? options.voxelBackend : null;
    this.voxelGpu = this.voxelMode && this.system === 'five-axis' && (native || Number(options.voxelResolutionMm) <= .5 && options.voxelBackend !== 'cpu')
      ? { status: null, task: null, batches: 0, milliseconds: 0, native, run: null } : null;
    if (this.voxelGpu) {
      const backend = this.voxelGpu;
      (native ? probeNativeVoxel(native) : probeVoxelGpu()).then(status => {
        backend.status = status;
        if (native && !status.available) backend.error = status.reason;
        if (this.voxelGpu === backend) this.invalidate();
      });
    }
    if (this.system !== 'turn') {
      const [x, y, z] = dimensions;
      const bounds = cuttingBounds(points, ['x', 'y', 'z']);
      const centerOnPath = !cylinder && this.system !== 'five-axis' && bounds;
      const centerX = centerOnPath ? (bounds.x[0] + bounds.x[1]) / 2 : 0;
      const centerY = centerOnPath ? (bounds.y[0] + bounds.y[1]) / 2 : 0;
      const tableTop = MILL_TABLE_TOP;
      const resolution = Math.max(MILL_SURFACE_MIN_CELL_MM, Math.sqrt((x * y) / MILL_SURFACE_MAX_VERTICES));
      const nx = Math.max(1, Math.ceil(x / resolution));
      const ny = Math.max(1, Math.ceil(y / resolution));
      this.workOrigin = new THREE.Vector3(0, tableTop + z * MODEL_SCALE, 0);
      this.fixtureOrigin = new THREE.Vector3(centerX * MODEL_SCALE, this.workOrigin.y, -centerY * MODEL_SCALE);
      for (const [index, box] of fixtures.entries()) {
        const [cx, cy, cz] = box.center, [sx, sy, sz] = box.size;
        const geometry = new THREE.BoxGeometry(sx * MODEL_SCALE, sz * MODEL_SCALE, sy * MODEL_SCALE);
        const material = new THREE.MeshStandardMaterial({ color: 0xb88940, metalness: .45, roughness: .48 });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set(cx * MODEL_SCALE, cz * MODEL_SCALE, -cy * MODEL_SCALE).add(this.fixtureOrigin);
        mesh.name = 'fixture-box-' + (index + 1);
        mesh.userData.ownedMaterial = true;
        mesh.userData.fixture = true;
        this.stock.add(mesh);
      }
      this.stockCenter = new THREE.Vector3(centerX * MODEL_SCALE, tableTop + z * MODEL_SCALE / 2, -centerY * MODEL_SCALE);
      this.stockBounds = {
        x: [centerX - x / 2, centerX + x / 2],
        y: [centerY - y / 2, centerY + y / 2],
        z: [-z, 0],
      };
      this.stockFitsPath = !bounds || (
        bounds.x[0] >= centerX - x / 2 - 1e-6 && bounds.x[1] <= centerX + x / 2 + 1e-6 &&
        bounds.y[0] >= centerY - y / 2 - 1e-6 && bounds.y[1] <= centerY + y / 2 + 1e-6 &&
        bounds.z[0] >= -z - 1e-6
      );
      if (this.voxelMode) {
        this.millSurface = null;
        this.turnProfile = null;
        this.voxelStock = preparedCustomStock || new SparseVoxelStock({
          width: x,
          length: y,
          depth: z,
          shape: this.stockShape,
          mesh: options.stockMesh,
          resolution: Number(options.voxelResolutionMm) || 1,
          chunkSize: Number(options.voxelChunkSize) || 16,
          smoothNormals: options.voxelDisplaySmooth !== false,
        });
        this.voxelBaselineBuilding = true;
        this.voxelGroup = new THREE.Group();
        this.voxelGroup.name = 'sparse-voxel-stock';
        this.stock.add(this.voxelGroup);
        this.stockMesh = this.voxelGroup;
        const blank = meshStock ? this.makePreformGeometry(options.stockMesh) : cylinder ? new THREE.CylinderGeometry(x * MODEL_SCALE / 2, x * MODEL_SCALE / 2, z * MODEL_SCALE, 96) :
          new THREE.BoxGeometry(x * MODEL_SCALE, z * MODEL_SCALE, y * MODEL_SCALE);
        this.voxelBlank = this.mesh(blank, this.materials.stock, this.stock, meshStock ? [0, 0, 0] : this.stockCenter.toArray());
        this.rebuildVoxelStock({ budget: this.voxelMeshBudget, timeBudgetMs: this.voxelMeshBudgetMs });
        this.stockBase = this.workOrigin;
        return;
      }
      if (meshStock) {
        this.turnProfile = null;
        this.stockMesh = this.mesh(this.makePreformGeometry(options.stockMesh), this.materials.stock, this.stock);
        this.stockBase = this.workOrigin;
        return;
      }
      this.millSurface = {
        width: x, length: y, depth: z, nx, ny,
        cellX: x / nx, cellY: y / ny,
        startX: centerX - x / 2, startY: centerY - y / 2,
        values: new Float32Array((nx + 1) * (ny + 1)),
        revision: 0,
        dirty: null,
        removedVertices: 0,
        maxDepthMm: 0,
      };
      if (cylinder) {
        // 每行按圆周截弦分布顶点，保留现有高度场和增量更新，同时得到真正的圆形轮廓。
        const radius = x / 2;
        this.millSurface.rowStartX = new Float64Array(ny + 1);
        this.millSurface.rowCellX = new Float64Array(ny + 1);
        for (let j = 0; j <= ny; j++) {
          const yRow = -radius + j * y / ny;
          const halfWidth = Math.sqrt(Math.max(0, radius * radius - yRow * yRow));
          this.millSurface.rowStartX[j] = -halfWidth;
          this.millSurface.rowCellX[j] = 2 * halfWidth / nx;
        }
      }
      this.turnProfile = null;
      this.rebuildMillStock();
    } else {
      const [diameter, length] = dimensions;
      const scaledLength = length * MODEL_SCALE;
      this.workOrigin = new THREE.Vector3(100, 62, 0);
      this.stockCenter = new THREE.Vector3(100 - scaledLength / 2, 62, 0);
      this.turnStockDiameter = diameter;
      this.turnStockLength = length;
      this.turnStockRadius = diameter / 2;
      const jawOffset = this.turnStockRadius * MODEL_SCALE - 84;
      for (const jaw of this.axes.chuck.userData.jaws) {
        const angle = jaw.userData.angle;
        jaw.position.set(0, Math.cos(angle) * jawOffset, Math.sin(angle) * jawOffset);
      }
      const samples = Math.max(2, Math.ceil(length / TURN_PROFILE_STEP_MM));
      this.turnProfile = new Float32Array(samples + 1).fill(this.turnStockRadius);
      this.turnStats = { removedSlices: 0, maxDepthMm: 0 };
      this.turnDirty = null;
      const bounds = cuttingBounds(points, ['x', 'y', 'z']);
      this.stockFitsPath = !bounds || (
        bounds.x[1] <= diameter + 1e-6 &&
        bounds.z[0] >= -length - 1e-6
      );
      this.stockBounds = { x: [-length, 0], radius: [0, this.turnStockRadius] };
      this.turnProfileStep = length / samples;
      this.stockMesh = this.mesh(this.createTurnStockGeometry(), this.materials.stock, this.stock, this.stockCenter.toArray());
      this.stockMesh.rotation.z = Math.PI / 2;
      this.stock.position.y = this.stockCenter.y;
      this.stockMesh.position.y -= this.stockCenter.y;
    }
    this.stockBase = this.workOrigin;
  }

  rebuildMillStock() {
    if (this.voxelMode) return this.rebuildVoxelStock({ budget: this.voxelMeshBudget, timeBudgetMs: this.voxelMeshBudgetMs });
    const surface = this.millSurface;
    if (!surface) return;
    const { nx, ny, cellX, cellY, startX, startY, values, depth } = surface;
    const index = (i, j) => j * (nx + 1) + i;
    const vertexPosition = (i, j) => [
      this.millGridX(i, j) * MODEL_SCALE,
      this.workOrigin.y + values[index(i, j)] * MODEL_SCALE,
      -(startY + j * cellY) * MODEL_SCALE,
    ];
    const geometry = this.millTopGeometry;
    if (!geometry) {
      const positions = new Float32Array((nx + 1) * (ny + 1) * 3);
      const indices = [];
      for (let j = 0; j <= ny; j++) {
        for (let i = 0; i <= nx; i++) positions.set(vertexPosition(i, j), index(i, j) * 3);
      }
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const a = index(i, j), b = index(i + 1, j), c = index(i, j + 1), d = index(i + 1, j + 1);
          indices.push(a, b, c, b, d, c);
        }
      }
      const topGeometry = new THREE.BufferGeometry();
      topGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      topGeometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(positions.length), 3));
      topGeometry.setIndex(indices);
      this.millTopGeometry = topGeometry;
      this.millTopMesh = this.mesh(topGeometry, this.materials.stock, this.stock);
      this.stockMesh = this.millTopMesh;
      this.refreshMillSurfaceRegion(0, 0, nx, ny);
      topGeometry.boundingBox = new THREE.Box3(
        new THREE.Vector3(startX * MODEL_SCALE, this.workOrigin.y - depth * MODEL_SCALE, -(startY + surface.length) * MODEL_SCALE),
        new THREE.Vector3((startX + surface.width) * MODEL_SCALE, this.workOrigin.y, -startY * MODEL_SCALE),
      );
      topGeometry.boundingSphere = topGeometry.boundingBox.getBoundingSphere(new THREE.Sphere());
    } else if (surface.dirty) {
      const { minI, minJ, maxI, maxJ } = surface.dirty;
      this.refreshMillSurfaceRegion(minI, minJ, maxI, maxJ);
      surface.dirty = null;
    }

    const worldPoint = (i, j) => vertexPosition(i, j);
    const wallPositions = [];
    const bottomY = this.workOrigin.y - depth * MODEL_SCALE;
    const addWall = (a, b) => {
      const lowerA = [a[0], bottomY, a[2]], lowerB = [b[0], bottomY, b[2]];
      wallPositions.push(...a, ...b, ...lowerB, ...a, ...lowerB, ...lowerA);
    };
    for (let j = 0; j < ny; j++) {
      addWall(worldPoint(0, j), worldPoint(0, j + 1));
      addWall(worldPoint(nx, j + 1), worldPoint(nx, j));
    }
    for (let i = 0; i < nx; i++) {
      addWall(worldPoint(i + 1, 0), worldPoint(i, 0));
      addWall(worldPoint(i, ny), worldPoint(i + 1, ny));
    }
    if (this.millWallsMesh) {
      const attribute = this.millWallsMesh.geometry.getAttribute('position');
      if (attribute.array.length === wallPositions.length) {
        attribute.array.set(wallPositions);
        attribute.needsUpdate = true;
        this.millWallsMesh.geometry.computeVertexNormals();
      } else {
        this.stock.remove(this.millWallsMesh);
        this.millWallsMesh.geometry.dispose();
        this.millWallsMesh = null;
      }
    }
    if (!this.millWallsMesh) {
      const wallGeometry = new THREE.BufferGeometry();
      wallGeometry.setAttribute('position', new THREE.Float32BufferAttribute(wallPositions, 3));
      wallGeometry.computeVertexNormals();
      this.millWallsMesh = this.mesh(wallGeometry, this.materials.stock, this.stock);
    }

    if (!this.millBottomMesh) {
      if (surface.rowStartX) {
        const rim = [];
        for (let j = 0; j <= ny; j++) rim.push(worldPoint(0,j));
        for (let j = ny - 1; j > 0; j--) rim.push(worldPoint(nx,j));
        const bottomPositions = [];
        for (let k = 0; k < rim.length; k++) {
          const first = rim[k], last = rim[(k+1) % rim.length];
          bottomPositions.push(0,bottomY,0,first[0],bottomY,first[2],last[0],bottomY,last[2]);
        }
        const bottom = new THREE.BufferGeometry();
        bottom.setAttribute('position',new THREE.Float32BufferAttribute(bottomPositions,3));
        bottom.computeVertexNormals();
        this.millBottomMesh = this.mesh(bottom,this.materials.stock,this.stock,[0,0,0],{castShadow:false});
        return;
      }
      const bottom = new THREE.PlaneGeometry(surface.width * MODEL_SCALE, surface.length * MODEL_SCALE);
      this.millBottomMesh = this.mesh(bottom, this.materials.stock, this.stock, [
        this.stockCenter.x,
        bottomY,
        this.stockCenter.z,
      ], { castShadow: false });
      this.millBottomMesh.rotation.x = Math.PI / 2;
    }
  }

  clearVoxelDisplay() {
    this.cancelVoxelGpuBatch({ retire: true });
    if (this.voxelTrace) this.voxelTrace.displayed = null;
    this.voxelGpu = null;
    for (const geometry of this.voxelStaged.values()) geometry?.dispose();
    this.voxelStaged.clear();
    const visible = new Set([...this.voxelMeshes.values()].map(mesh => mesh.geometry));
    for (const geometry of this.voxelBaselineGeometries.values()) {
      if (geometry && !visible.has(geometry)) geometry.dispose();
    }
    this.voxelChangedMeshes.clear();
    this.voxelDisplayedRemoved = 0;
    this.voxelDisplayedProgress = 0;
    this.voxelBlank = null;
  }

  makePreformGeometry({ vertices, indices }) {
    const positions = new Float32Array(vertices.length);
    for (let i = 0; i < vertices.length; i += 3) {
      positions[i] = vertices[i] * MODEL_SCALE;
      positions[i + 1] = this.workOrigin.y + vertices[i + 2] * MODEL_SCALE;
      positions[i + 2] = -vertices[i + 1] * MODEL_SCALE;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }

  setVoxelChunkMesh(key, geometry) {
    const previous = this.voxelMeshes.get(key);
    if (previous) {
      if (previous.geometry === geometry) return;
      if (previous.geometry !== this.voxelBaselineGeometries.get(key)) previous.geometry.dispose();
      if (geometry) { previous.geometry = geometry; return; }
      this.voxelGroup.remove(previous);
      this.voxelMeshes.delete(key);
    }
    if (!geometry) return;
    const mesh = this.mesh(geometry, this.voxelMaterial, this.voxelGroup);
    mesh.name = `voxel-chunk-${key}`;
    this.voxelMeshes.set(key, mesh);
  }

  rebuildVoxelStock({ budget = Infinity, timeBudgetMs = Infinity } = {}) {
    if (!this.voxelStock || !this.voxelGroup) return;
    const started = performance.now();
    const trace = this.voxelTrace;
    const beforeProgress = trace && this.voxelDisplayedProgress;
    const beforeRemoved = trace && this.voxelDisplayedRemoved;
    const pendingBefore = trace && this.voxelMeshPending();
    let processed = 0;
    while (processed < budget && (processed === 0 || performance.now() - started < timeBudgetMs)) {
      const update = this.voxelStock.consumeNextDirtyChunk();
      if (!update) break;
      processed++;
      const geometry = update.geometry ? this.makeVoxelGeometry(update.geometry) : null;
      this.voxelStaged.get(update.key)?.dispose();
      this.voxelStaged.set(update.key, geometry);
    }
    // 一次提交该批相邻块，避免相邻块仍是旧轮廓时留下孔洞或重叠面。
    if (!this.voxelStock.dirtyChunks.size && this.voxelStaged.size) {
      for (const [key, geometry] of this.voxelStaged) {
        if (this.voxelBaselineBuilding) {
          if (geometry) this.voxelBaselineGeometries.set(key, geometry);
        } else this.voxelChangedMeshes.add(key);
        this.setVoxelChunkMesh(key, geometry);
      }
      this.voxelStaged.clear();
      this.voxelDisplayedRemoved = this.voxelStock.removedVoxels;
      this.invalidate();
    }
    if (this.voxelBaselineBuilding && !this.voxelStock.dirtyChunks.size) {
      this.voxelBaselineBuilding = false;
      this.voxelBaselineReady = true;
      if (this.voxelBlank) {
        this.stock.remove(this.voxelBlank);
        this.voxelBlank.geometry.dispose();
        this.voxelBlank = null;
      }
    }
    if (!this.voxelMeshPending() && this.voxelDisplayedProgress !== this.cutProgress) {
      this.voxelDisplayedProgress = this.cutProgress;
      // 原生批次后跟随无去料 M30 时，刀位可能已静止，仍需提交终态画面。
      if (this.voxelGpu?.native && this.cutProgress === 1) this.invalidate();
    }
    this.voxelLastMeshMs = performance.now() - started;
    if (trace) {
      const source = this.voxelGpu?.run?.traceCommit;
      const ended = performance.now();
      const pendingAfter = this.voxelMeshPending();
      trace.add('mesh', started, { ...source, processed, pendingBefore, pendingAfter }, ended);
      if (!pendingAfter && (beforeProgress !== this.voxelDisplayedProgress || beforeRemoved !== this.voxelDisplayedRemoved || pendingBefore)) {
        trace.displayed = source;
        trace.add('publish', ended, { ...source, displayedProgress: this.voxelDisplayedProgress,
          displayedRemoved: this.voxelDisplayedRemoved }, ended);
      }
    }
    return processed;
  }

  makeVoxelGeometry({ positions: sourcePositions, normals: sourceNormals, indices, cutFaces }) {
    const positions = new Float32Array(sourcePositions.length);
    const normals = new Float32Array(sourceNormals.length);
    const colors = new Float32Array(sourcePositions.length);
    for (let index = 0; index < sourcePositions.length; index += 3) {
      const x = sourcePositions[index], y = sourcePositions[index + 1], z = sourcePositions[index + 2];
      positions[index] = x * MODEL_SCALE;
      positions[index + 1] = this.workOrigin.y + z * MODEL_SCALE;
      positions[index + 2] = -y * MODEL_SCALE;
      normals[index] = sourceNormals[index];
      normals[index + 1] = sourceNormals[index + 2];
      normals[index + 2] = -sourceNormals[index + 1];
      const cut = cutFaces[index / 3];
      colors[index] = cut ? .43 : 1;
      colors[index + 1] = cut ? .64 : 1;
      colors[index + 2] = cut ? .84 : 1;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }

  millGridX(i, j) {
    const surface = this.millSurface;
    return surface.rowStartX ? surface.rowStartX[j] + i * surface.rowCellX[j] : surface.startX + i * surface.cellX;
  }

  markMillDirty(i, j) {
    const surface = this.millSurface;
    if (!surface) return;
    surface.dirty ??= { minI: surface.nx, minJ: surface.ny, maxI: 0, maxJ: 0 };
    surface.dirty.minI = Math.min(surface.dirty.minI, i);
    surface.dirty.minJ = Math.min(surface.dirty.minJ, j);
    surface.dirty.maxI = Math.max(surface.dirty.maxI, i);
    surface.dirty.maxJ = Math.max(surface.dirty.maxJ, j);
  }

  refreshMillSurfaceRegion(minI, minJ, maxI, maxJ) {
    const surface = this.millSurface;
    const { nx, ny, values, cellX, cellY, startX, startY } = surface;
    minI = Math.max(0, minI - 1); minJ = Math.max(0, minJ - 1);
    maxI = Math.min(nx, maxI + 1); maxJ = Math.min(ny, maxJ + 1);
    const positions = this.millTopGeometry.getAttribute('position');
    const normals = this.millTopGeometry.getAttribute('normal');
    positions.clearUpdateRanges();
    normals.clearUpdateRanges();
    const index = (i, j) => j * (nx + 1) + i;
    const height = (i, j) => values[index(Math.max(0, Math.min(nx, i)), Math.max(0, Math.min(ny, j)))];
    const addRange = (attribute, row, first, last) => {
      const offset = (row * (nx + 1) + first) * 3;
      const count = (last - first + 1) * 3;
      attribute.addUpdateRange(offset, count);
    };
    for (let j = minJ; j <= maxJ; j++) {
      for (let i = minI; i <= maxI; i++) {
        const vertex = index(i, j);
        positions.setXYZ(vertex, this.millGridX(i,j) * MODEL_SCALE, this.workOrigin.y + values[vertex] * MODEL_SCALE, -(startY + j * cellY) * MODEL_SCALE);
        const left = Math.max(0,i-1), right = Math.min(nx,i+1), down = Math.max(0,j-1), up = Math.min(ny,j+1);
        const spanX = this.millGridX(right,j)-this.millGridX(left,j);
        const dx = surface.rowStartX ? (Math.abs(spanX) > 1e-9 ? (height(right,j)-height(left,j))/spanX : 0)
          : (height(i + 1, j) - height(i - 1, j)) / (2 * cellX);
        const dy = surface.rowStartX ? (height(i,up)-height(i,down)-dx*(this.millGridX(i,up)-this.millGridX(i,down)))/((up-down)*cellY)
          : (height(i, j + 1) - height(i, j - 1)) / (2 * cellY);
        const normalLength = Math.hypot(dx, dy, 1);
        normals.setXYZ(vertex, -dx / normalLength, 1 / normalLength, dy / normalLength);
      }
      addRange(positions, j, minI, maxI);
      addRange(normals, j, minI, maxI);
    }
    positions.needsUpdate = true;
    normals.needsUpdate = true;
  }

  createTurnStockGeometry() {
    const points = [new THREE.Vector2(0, -this.turnStockLength * MODEL_SCALE / 2)];
    const last = this.turnProfile.length - 1;
    for (let index = last; index >= 0; index--) {
      const z = -this.turnStockLength + index * this.turnProfileStep;
      const axial = this.stockCenter.x - (this.workOrigin.x + z * MODEL_SCALE);
      points.push(new THREE.Vector2(this.turnProfile[index] * MODEL_SCALE, axial));
    }
    points.push(new THREE.Vector2(0, this.turnStockLength * MODEL_SCALE / 2));
    return new THREE.LatheGeometry(points, LATHE_SEGMENTS);
  }

  rebuildTurnStock() {
    if (!this.turnProfile || !this.stockMesh) return;
    const geometry = this.stockMesh.geometry;
    const positions = geometry.getAttribute('position');
    const normals = geometry.getAttribute('normal');
    const rows = this.turnProfile.length + 2;
    if (positions.count !== (LATHE_SEGMENTS + 1) * rows) {
      const replacement = this.createTurnStockGeometry();
      geometry.dispose();
      this.stockMesh.geometry = replacement;
      replacement.computeBoundingSphere();
      this.turnDirty = null;
      return;
    }
    if (!this.turnDirty) return;
    const minRow = Math.max(1, this.turnProfile.length - this.turnDirty.maxSample);
    const maxRow = Math.min(rows - 2, this.turnProfile.length - this.turnDirty.minSample);
    const normalMinRow = Math.max(0, minRow - 1);
    const normalMaxRow = Math.min(rows - 1, maxRow + 1);
    positions.clearUpdateRanges();
    normals.clearUpdateRanges();
    for (let ring = 0; ring <= LATHE_SEGMENTS; ring++) {
      const angle = ring / LATHE_SEGMENTS * Math.PI * 2;
      const sin = Math.sin(angle), cos = Math.cos(angle);
      for (let row = minRow; row <= maxRow; row++) {
        const radius = this.turnProfile[this.turnProfile.length - row] * MODEL_SCALE;
        const vertex = ring * rows + row;
        positions.setXYZ(vertex, radius * sin, positions.getY(vertex), radius * cos);
      }
      positions.addUpdateRange((ring * rows + minRow) * 3, (maxRow - minRow + 1) * 3);
      normals.addUpdateRange((ring * rows + normalMinRow) * 3, (normalMaxRow - normalMinRow + 1) * 3);
    }
    geometry.computeVertexNormals();
    positions.needsUpdate = true;
    normals.needsUpdate = true;
    this.turnDirty = null;
  }

  makeTool(index = 1, geometry = {}) {
    const toolNumber = Number.isInteger(Number(index)) && Number(index) >= 1 && Number(index) <= 32 ? Number(index) : 1;
    this.clear(this.tool);
    this.tool.position.set(0, 0, 0);
    this.tool.rotation.set(0, 0, 0);
    this.tool.scale.set(1,1,1);
    this.tool.userData.toolNumber = toolNumber;
    const requestedShape = geometry.shape || (toolNumber === 2 ? 'ball' : 'flat');
    const shape = ['flat', 'ball', 'bull', 'taper-ball'].includes(requestedShape) ? requestedShape : 'flat';
    const ball = shape === 'ball';
    this.tool.userData.shape = shape;
    delete this.tool.userData.profile;
    delete this.tool.userData.nonCuttingProfile;
    delete this.tool.userData.fixtureCuttingProfile;
    delete this.tool.userData.assemblySource;
    this.tool.userData.physicalX = Number(geometry.physicalX) || 0;
    this.tool.userData.physicalZ = Number(geometry.physicalZ) || 0;
    this.mountedTool = toolNumber;
    if (!this.toolChange.active) this.toolChange.mountedTool = toolNumber;
    this.turnToolHolder = null;
    if (this.system === 'turn') {
      this.axes.turret.add(this.tool);
      this.tool.name = 'lathe-turning-tool';
      const outline = new THREE.Shape();
      outline.moveTo(0, 0);
      outline.lineTo(24, 12);
      outline.lineTo(4, 30);
      outline.closePath();
      const insert = this.mesh(new THREE.ExtrudeGeometry(outline, { depth: 8, bevelEnabled: false }), this.materials.insert, this.tool, [0, 4, 0]);
      insert.rotation.x = Math.PI / 2;
      insert.name = 'lathe-cutting-insert';
      this.turnToolHolder = new THREE.Group();
      this.turnToolHolder.name = 'lathe-tool-shank';
      this.tool.add(this.turnToolHolder);
      this.box(this.turnToolHolder, [18, 0, 95], [32, 24, 146], this.materials.cutter, { radius: 3 }).name = 'lathe-tool-bar';
      this.box(this.turnToolHolder, [18, 18, 146], [46, 12, 36], this.materials.steel, { radius: 3 }).name = 'lathe-tool-clamp';
      this.cylinder(this.turnToolHolder, [18, 28, 146], 6, 6, 8, this.materials.rail, 12).name = 'lathe-clamp-screw';
    } else {
      this.scene.add(this.tool);
      this.tool.name = 'mill-tool';
      const radiusMm = millToolRadius(toolNumber, geometry.radius);
      const radius = radiusMm * MODEL_SCALE;
      const extension = (geometry.physicalLength || 0) * MODEL_SCALE;
      this.tool.userData.physicalLength = Number(geometry.physicalLength) || 0;
      this.tool.userData.mountOffsetY = 334 + extension;
      const profiled = this.system === 'five-axis' || this.voxelMode || shape === 'bull' || shape === 'taper-ball';
      const toolScaleY = profiled ? 1 : Math.max(.05, (334 + extension) / 334);
      const holderShift = profiled ? extension : 0;
      const edgeStart = ball ? Math.min(radius,76) : 0;
      let cuttingHeight = 76, radiusAt = () => radius;
      let measuredHolder;
      const legacyComponents = [];
      if (profiled) {
        const profile = resolveMillCutter({ ...geometry, shape, radius: radiusMm });
        this.tool.userData.profile = profile;
        this.tool.userData.fixtureCuttingProfile = [{ role: 'cutter', lower: 0, upper: profile.cuttingLength, radius: profile.endRadius }];
        cuttingHeight = profile.cuttingLength * MODEL_SCALE;
        radiusAt = height => millCutterRadiusAt(profile, height / MODEL_SCALE) * MODEL_SCALE;
        // 刀长差只延长刀杆和抬高夹头，不改变切削刃、夹头和法兰尺寸。
        const contour = millCutterContour(profile).map(([r, y]) => new THREE.Vector2(r * MODEL_SCALE, y * MODEL_SCALE));
        const cutter = this.mesh(new THREE.LatheGeometry(contour, 64), this.materials.cutter, this.tool);
        cutter.name = ball ? 'mill-ball-tip' : 'mill-cutting-body';
        cutter.userData.profile = profile;
        const assembly = this.system === 'five-axis' ? resolveMillAssembly(geometry, profile) : { source: 'default' };
        this.tool.userData.assemblySource = assembly.source;
        if (assembly.source === 'measured') {
          this.tool.userData.nonCuttingProfile = assembly.components;
          // 显示和碰撞读取同一组毫米尺寸。刀柄上端接到现有主轴接口。
          for (const component of assembly.components) {
            const { role, lower, upper, radius } = component;
            const r = radius * MODEL_SCALE;
            this.cylinder(this.tool, [0, (lower + upper) * MODEL_SCALE / 2, 0], r, r, (upper - lower) * MODEL_SCALE,
              role === 'shank' ? this.materials.steel : this.materials.dark, 64).name = `mill-tool-${role}`;
            if (role === 'holder') measuredHolder = component;
          }
        } else {
          const shankStart = cuttingHeight;
          const shankEnd = Math.max(shankStart + .01, 184 + holderShift);
          const shankRadius = radiusAt(cuttingHeight) * .9;
          this.cylinder(this.tool, [0, (shankStart + shankEnd) / 2, 0], shankRadius, shankRadius, shankEnd - shankStart,
            this.system === 'five-axis' ? this.materials.steel : this.materials.cutter, 40).name = 'mill-tool-shank';
          this.tool.userData.nonCuttingProfile = [
            { role: 'shank', lower: profile.cuttingLength, upper: shankEnd / MODEL_SCALE, radius: shankRadius / MODEL_SCALE },
            { role: 'holder', lower: (182 + holderShift) / MODEL_SCALE, upper: (198 + holderShift) / MODEL_SCALE, radius: radiusMm * 1.5 },
            { role: 'holder', lower: (198 + holderShift) / MODEL_SCALE, upper: (318 + holderShift) / MODEL_SCALE, radius: 27 / MODEL_SCALE },
            { role: 'holder', lower: (318 + holderShift) / MODEL_SCALE, upper: (334 + holderShift) / MODEL_SCALE, radius: 39 / MODEL_SCALE },
          ];
        }
      } else {
        const cutter = this.cylinder(this.tool, [0,(76 + edgeStart) / 2,0], radius, ball ? radius : radius * .88, Math.max(.01,76-edgeStart), this.materials.cutter, 48);
        cutter.name = 'mill-cutting-body';
        this.tool.userData.fixtureCuttingProfile = axialMeshSections(cutter, 'cutter', MODEL_SCALE, toolScaleY);
        const shank = this.cylinder(this.tool, [0, 130, 0], radius * .9, radius * .9, 108, this.materials.cutter, 40);
        shank.name = 'mill-tool-shank';
        legacyComponents.push(...axialMeshSections(shank, 'shank', MODEL_SCALE, toolScaleY));
      }
      if (!measuredHolder) {
        const holders = [
          this.cylinder(this.tool, [0, 190 + holderShift, 0], radius * 1.5, radius * 1.5, 16, this.materials.accent, 40),
          this.cylinder(this.tool, [0, 258 + holderShift, 0], 25, 27, 120, this.materials.dark, 40),
          this.cylinder(this.tool, [0, 326 + holderShift, 0], 39, 39, 16, this.materials.steel, 40),
        ];
        if (!profiled) this.tool.userData.nonCuttingProfile = legacyComponents.concat(
          holders.flatMap(mesh => axialMeshSections(mesh, 'holder', MODEL_SCALE, toolScaleY)));
      }
      if (ball && !profiled) {
        const sphere = this.mesh(new THREE.SphereGeometry(radius, 32, 20), this.materials.cutter, this.tool, [0, radius, 0]);
        sphere.name = 'mill-ball-tip';
        this.tool.userData.fixtureCuttingProfile.push(...axialMeshSections(sphere, 'cutter', MODEL_SCALE, toolScaleY));
      }
      if (this.system === 'five-axis') {
        // 刀柄上的单条对位色标随鼻端旋转，可在主轴近景辨别旋向。
        const { lower, upper, radius } = measuredHolder || {};
        const mark = measuredHolder
          ? new THREE.CylinderGeometry(radius * MODEL_SCALE + .1, radius * MODEL_SCALE + .1, Math.min(48, (upper - lower) * MODEL_SCALE * .7), 12, 1, true, 0, .62)
          : new THREE.CylinderGeometry(26.4, 27.3, 48, 12, 1, true, 0, .62);
        const markHeight = measuredHolder ? (lower + upper) * MODEL_SCALE / 2 : 247 + holderShift;
        this.mesh(mark, this.materials.accent, this.tool, [0, markHeight, 0]).name = 'holder-phase-mark';
      }
      // 四条螺旋刃线提供旋向与转速的视觉参照，沿刀体轴心旋转。
      for (let flute = 0; flute < 4; flute++) {
        const path = Array.from({ length: 25 }, (_, i) => {
          const angle = flute * Math.PI / 2 + i / 24 * Math.PI * 1.4;
          const edgeInset = Math.min(2, cuttingHeight / 4);
          const height = profiled ? edgeInset + i / 24 * (cuttingHeight - 2 * edgeInset)
            : edgeStart + 2 + i / 24 * (72-edgeStart);
          const fluteRadius = (profiled ? radiusAt(height) : radius) * 1.005;
          return new THREE.Vector3(Math.cos(angle) * fluteRadius, profiled ? height / toolScaleY : height, Math.sin(angle) * fluteRadius);
        });
        this.tool.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(path), new THREE.LineBasicMaterial({ color: 0x314149 })));
      }
      this.tool.scale.y = toolScaleY;
    }
    this.invalidate();
  }

  isToolChanging() { return !!this.toolChange?.active; }

  setToolChangePaused(paused) {
    if (this.toolChange) this.toolChange.paused = !!paused;
  }

  cancelToolChange() {
    if (!this.toolChange?.active) return null;
    const cancelledPoint = this.mountedTool === this.toolChange.toTool && this.toolChange.targetPoint
      ? [...this.toolChange.targetPoint]
      : [...(this.currentPoint || [0, 0, 0])];
    this.toolChange.active = false;
    this.toolChange.phase = 'cancelled';
    this.toolChange.offsetY = 0;
    this.toolChange.swapped = false;
    this.tool.visible = true;
    this.setPosition(cancelledPoint);
    this.toolChange.phase = 'idle';
    this.invalidate();
    return cancelledPoint;
  }

  beginToolChange({ fromTool = this.mountedTool, toTool, geometry = {} } = {}) {
    const target = Number(toTool);
    if (!Number.isInteger(target) || target < 1 || target > 32 || target === this.mountedTool) return false;
    if (this.toolChange.active) return true;
    const magazine = this.axes?.toolMagazine;
    // 真实 CAD 分组有明确的重复槽位时，拒绝把刀号静默折返到另一槽位。
    if (magazine?.userData.slots && target > magazine.userData.slots) return false;
    const indexObject = magazine || (this.system === 'turn' ? this.axes?.turret?.getObjectByName('lathe-indexing-turret') : null);
    const slots = magazine?.userData.slots || (this.system === 'turn' ? 8 : 3);
    const pitch = magazine?.userData.pitch || (Math.PI * 2 / slots);
    const indexAxis = magazine ? 'x' : 'y';
    const currentAngle = indexObject?.rotation[indexAxis] ?? 0;
    const targetBase = ((target - 1) % slots) * pitch;
    const delta = ((targetBase - currentAngle + Math.PI) % (Math.PI * 2)) - Math.PI;
    const oldGeometryLength = Number(this.tool.userData.physicalLength) || 0;
    const newGeometryLength = Number(geometry.physicalLength) || 0;
    const lengthDelta = newGeometryLength - oldGeometryLength;
    const targetPoint = [...(this.currentPoint || [0, 0, 0])];
    if (this.system !== 'turn') targetPoint[2] -= lengthDelta;
    else {
      targetPoint[0] -= Number(geometry.physicalX || 0) - Number(this.tool.userData.physicalX || 0);
      targetPoint[2] -= Number(geometry.physicalZ || 0) - Number(this.tool.userData.physicalZ || 0);
    }
    this.toolChange = {
      active: true, phase: 'retract', progress: 0, fromTool: this.mountedTool,
      toTool: target, mountedTool: this.mountedTool, paused: false, offsetY: 0,
      lift: this.system === 'turn' ? 82 : MILL_TOOL_CHANGE_LIFT, elapsed: 0, duration: 1.8,
      swapped: false, history: [...(this.toolChange.history || [])].slice(-15), geometry,
      indexObject, indexAxis, indexStart: currentAngle,
      indexDelta: delta, indexPitch: pitch, lengthDelta, targetPoint,
    };
    this.setSpindleRunning(false);
    this.setCoolant(false);
    this.setCuttingActive(false);
    this.invalidate();
    return true;
  }

  animateToolChange(delta) {
    const change = this.toolChange;
    if (!change?.active) return false;
    if (change.paused) return true;
    change.elapsed = Math.min(change.duration, change.elapsed + Math.max(0, delta));
    const progress = change.progress = THREE.MathUtils.clamp(change.elapsed / change.duration, 0, 1);
    const smooth = value => value * value * (3 - 2 * value);
    if (progress < .28) {
      change.phase = 'retract';
      change.offsetY = change.lift * smooth(progress / .28);
    } else if (progress < .68) {
      change.phase = 'index';
      change.offsetY = change.lift;
      const t = smooth((progress - .28) / .4);
      const angle = change.indexStart + change.indexDelta * t;
      if (change.indexObject) change.indexObject.rotation[change.indexAxis] = angle;
      if (!change.indexObject && this.system !== 'five-axis') this.tool.rotation.y = change.indexDelta * t;
    } else if (progress < .82) {
      change.phase = 'exchange';
      change.offsetY = change.lift;
      if (!change.swapped) {
        change.swapped = true;
        this.tool.visible = false;
      }
    } else {
      change.phase = 'engage';
      // 软件渲染或后台标签页可能让一帧跨过 exchange 区间，不能因此跳过实际换刀。
      if (!change.swapped) {
        change.swapped = true;
        this.tool.visible = false;
      }
      if (change.swapped && this.mountedTool !== change.toTool) {
        this.makeTool(change.toTool, change.geometry);
        this.tool.visible = true;
        change.mountedTool = this.mountedTool;
      }
      change.offsetY = change.lift * (1 - smooth((progress - .82) / .18));
      if (change.indexObject) change.indexObject.rotation[change.indexAxis] = change.indexStart + change.indexDelta;
      else this.tool.rotation.y = 0;
    }
    const displayPoint = this.mountedTool === change.toTool && change.targetPoint ? change.targetPoint : (this.currentPoint || [0, 0, 0]);
    this.setPosition(displayPoint);
    if (progress >= 1) {
      change.active = false;
      change.phase = 'complete';
      change.offsetY = 0;
      change.mountedTool = this.mountedTool;
      change.history.push({ fromTool: change.fromTool, toTool: change.toTool, duration: change.duration });
      this.setPosition(change.targetPoint || this.currentPoint || [0, 0, 0]);
      change.phase = 'idle';
    }
    this.invalidate();
    return true;
  }

  inspectToolChange() {
    const change = this.toolChange || {};
    const magazine = this.axes?.toolMagazine;
    return {
      active: !!change.active, phase: change.phase, progress: change.progress || 0,
      elapsed: change.elapsed || 0, duration: change.duration || 0, swapped: !!change.swapped,
      fromTool: change.fromTool, toTool: change.toTool, mountedTool: this.mountedTool,
      paused: !!change.paused, modelId: this.modelId, toolParent: this.tool.parent?.name || null,
      magazineRotation: magazine?.rotation.x ?? null, magazineSlots: magazine?.userData.slots ?? null,
      history: [...(change.history || [])],
    };
  }

  exportToolChangeState() {
    const change = this.toolChange || {};
    const indexAngle = change.indexObject && change.indexAxis
      ? change.indexObject.rotation[change.indexAxis] : null;
    return {
      active: !!change.active, phase: change.phase || 'idle', progress: change.progress || 0,
      elapsed: change.elapsed || 0, duration: change.duration || 0,
      fromTool: change.fromTool || this.mountedTool, toTool: change.toTool || this.mountedTool,
      mountedTool: this.mountedTool, paused: true, swapped: !!change.swapped,
      offsetY: change.offsetY || 0, lift: change.lift || 0, geometry: { ...(change.geometry || {}) },
      indexAxis: change.indexAxis || null, indexStart: change.indexStart || 0,
      indexDelta: change.indexDelta || 0, indexPitch: change.indexPitch || 0, indexAngle,
      lengthDelta: change.lengthDelta || 0, targetPoint: change.targetPoint ? [...change.targetPoint] : null,
      magazineSlots: this.axes?.toolMagazine?.userData.slots ?? null,
      history: [...(change.history || [])],
    };
  }

  restoreToolChangeState(snapshot, { mountedTool, geometry, position, rotary } = {}) {
    const change = snapshot || {};
    const indexObject = this.axes?.toolMagazine || (this.system === 'turn'
      ? this.axes?.turret?.getObjectByName('lathe-indexing-turret') : null);
    const indexAxis = indexObject ? (change.indexAxis || (this.axes?.toolMagazine ? 'x' : 'y')) : null;
    if (change.active && change.magazineSlots != null && indexObject?.userData.slots !== change.magazineSlots) {
      throw new Error('换刀断点与当前刀库槽数不一致');
    }
    const actualTool = Number(mountedTool) || Number(change.mountedTool) || this.mountedTool || 1;
    this.makeTool(actualTool, geometry || {});
    if (indexObject && indexAxis && Number.isFinite(change.indexAngle)) indexObject.rotation[indexAxis] = change.indexAngle;
    this.toolChange = {
      active: !!change.active, phase: change.active ? change.phase : 'idle',
      progress: THREE.MathUtils.clamp(Number(change.progress) || 0, 0, 1),
      elapsed: Math.max(0, Number(change.elapsed) || 0), duration: Math.max(.001, Number(change.duration) || 1.8),
      fromTool: Number(change.fromTool) || actualTool, toTool: Number(change.toTool) || actualTool,
      mountedTool: actualTool, paused: true, swapped: !!change.swapped,
      offsetY: change.active ? Number(change.offsetY) || 0 : 0,
      lift: Number(change.lift) || (this.system === 'turn' ? 82 : MILL_TOOL_CHANGE_LIFT),
      geometry: { ...(change.geometry || geometry || {}) }, indexObject, indexAxis,
      indexStart: Number(change.indexStart) || 0, indexDelta: Number(change.indexDelta) || 0,
      indexPitch: Number(change.indexPitch) || 0, lengthDelta: Number(change.lengthDelta) || 0,
      targetPoint: Array.isArray(change.targetPoint) ? [...change.targetPoint] : (position ? [...position] : [0, 0, 0]),
      history: Array.isArray(change.history) ? change.history.map(entry => ({ ...entry })) : [],
    };
    const displayPoint = this.toolChange.active && this.toolChange.swapped && this.toolChange.progress >= .82
      ? this.toolChange.targetPoint : (position || this.currentPoint || [0, 0, 0]);
    this.tool.visible = !this.toolChange.active || !this.toolChange.swapped || this.toolChange.progress >= .82;
    this.setSpindleRunning(false);
    this.setCoolant(false);
    this.setToolChangePaused(true);
    this.setPosition(displayPoint, rotary);
    this.invalidate();
  }

  world(point) {
    return this.system !== 'turn'
      ? new THREE.Vector3(point[0] * MODEL_SCALE, this.workOrigin.y + point[2] * MODEL_SCALE, -point[1] * MODEL_SCALE)
      : new THREE.Vector3(this.workOrigin.x + point[2] * MODEL_SCALE, this.workOrigin.y, point[0] * MODEL_SCALE / 2);
  }

  stockPathPoint(first, last, t, axialOffset = 0) {
    const kinematics = this.fiveAxisKinematics();
    const pose = last.workSegment ? kinematics.interpolatePose(first, last, t) : null;
    if (pose?.partTip) {
      const point = new THREE.Vector3(pose.partTip[0] * MODEL_SCALE,
        this.workOrigin.y + pose.partTip[2] * MODEL_SCALE, -pose.partTip[1] * MODEL_SCALE);
      if (axialOffset) {
        const direction = kinematics.toolDirectionInPart(pose.rotary);
        point.addScaledVector(new THREE.Vector3(direction[0], direction[2], -direction[1]), axialOffset * MODEL_SCALE);
      }
      return point;
    }
    const tip = this.world(first.p).lerp(this.world(last.p), t);
    tip.y += axialOffset * MODEL_SCALE;
    return this.modelAdapter.workLocal(tip, kinematics.interpolatePose(first, last, t).rotary);
  }

  fiveAxisKinematics() {
    // 五轴工作区在 CAD 加载前使用同系统的默认机型准备刀路。
    const model = getMachineModel(this.modelId);
    return getMachineKinematics(model?.systems.includes('five-axis') ? model.id : originalModelId('five-axis'));
  }

  rotarySubsteps(first, last, fraction = 1) {
    const sweep = axis => Math.abs((last.rotary?.[axis] || 0) - (first.rotary?.[axis] || 0));
    return Math.max(1, Math.ceil(fraction * Math.max(...this.fiveAxisKinematics().rotaryAxes.map(sweep)) / 2));
  }

  setPosition(point, rotary = null) {
    if (!this.workOrigin) return;
    this.previousRotary = this.currentRotary;
    if (rotary) {
      if (rotary.A !== this.currentRotary?.A || rotary.C !== this.currentRotary?.C) this.invalidate();
      this.currentRotary = { ...this.currentRotary, ...rotary };
    }
    if (!this.currentPoint || point.some((v, i) => v !== this.currentPoint[i])) this.invalidate();
    if (this.modelAdapter?.tableFrame) {
      const state = { ...this.modelSyncState(), point };
      this.modelAdapter.sync(state);
      for (const object of [this.stock, this.path]) {
        object.matrixAutoUpdate = false;
        object.matrix.copy(this.modelAdapter.tableFrame.matrixWorld);
        object.matrixWorldNeedsUpdate = true;
      }
      this.tool.position.copy(this.modelAdapter.toolTip(state));
    } else if (this.system !== 'turn') {
      const x = point[0] || 0;
      const y = point[1] || 0;
      const z = point[2] || 0;
      if (!this.modelAdapter) this.axes.table.position.set(-x * MODEL_SCALE, 0, y * MODEL_SCALE);
      this.stock.position.set(-x * MODEL_SCALE, 0, y * MODEL_SCALE);
      this.path.position.set(-x * MODEL_SCALE, 0, y * MODEL_SCALE);
      this.stock.matrixAutoUpdate = true;
      this.path.matrixAutoUpdate = true;
      this.tool.position.set(0, this.workOrigin.y + z * MODEL_SCALE + (this.toolChange?.offsetY || 0), 0);
      if (this.modelAdapter) this.modelAdapter.sync({ ...this.modelSyncState(), point: [...point] });
      else this.axes.spindle.position.y = this.workOrigin.y + z * MODEL_SCALE + this.tool.userData.mountOffsetY - this.axes.spindle.userData.noseY;
      // 换刀回缩阶段刀具和主轴箱保持同一挂点，交换完成后再一同下降。
      if (this.toolChange?.offsetY) this.axes.spindle.position.y += this.toolChange.offsetY;
    } else {
      const x = point[0] || 0;
      const z = point[2] || 0;
      this.axes.turret.position.set(this.workOrigin.x + z * MODEL_SCALE, this.workOrigin.y + (this.toolChange?.offsetY || 0), x * MODEL_SCALE / 2);
      this.tool.position.y = 0;
    }
    this.machine.updateMatrixWorld(true);
    const toolTip = this.tool.localToWorld(new THREE.Vector3());
    this.coolantJet.position.copy(toolTip);
    this.workLight.position.copy(toolTip).add(new THREE.Vector3(0, 900, 480));
    this.currentPoint = [...point];
  }

  updateManualCut(from, to, toolIndex = 1, radius = 5) {
    this.cuttingActivity = false;
    if (this.voxelMode && !this.voxelBaselineReady) return;
    const rotaryMotion = this.modelAdapter?.workLocal && ['A', 'C'].some(axis => this.previousRotary?.[axis] !== this.currentRotary?.[axis]);
    if (!from || (!rotaryMotion && from.every((value, i) => Math.abs(value - to[i]) < 1e-7))) return;
    if (this.voxelGpu?.native && this.spindleRunning) this.cancelVoxelGpuBatch({ retire: true });
    const points = [{ p: from, rotary: this.previousRotary }, { p: to, rotary: this.currentRotary, spindle: this.spindleRunning ? this.spindleDirection : 0, toolRadius: radius, toolShape: this.tool.userData.shape,
      toolGeometry: { ...(this.tool.userData.profile || {}), shape: this.tool.userData.shape, radius } }];
    const changed = this.system !== 'turn'
      ? this.removeMillSegment(points, 1, 0, 1, radius, toolIndex)
      : this.removeTurnSegment(points, 1, 0, 1);
    if (changed) {
      if (this.system !== 'turn') this.rebuildMillStock();
      else this.rebuildTurnStock();
      this.cuttingActivity = true;
      this.spawnChips();
    }
  }

  resetMaterialRemoval(points = [], toolIndex = 1) {
    this.cancelVoxelGpuBatch({ retire: true });
    if (this.voxelTrace) this.voxelTrace.displayed = null;
    this.cuttingActivity = false;
    this.cuttingActive = false;
    this.cutPoints = points;
    this.cutTool = toolIndex;
    this.cutProgress = 0;
    this.cutIndex = 0;
    this.cutT = 0;
    this.voxelTargetProgress = 0;
    if (this.system !== 'turn' && this.millSurface) {
      this.millSurface.values.fill(0);
      this.millSurface.revision++;
      this.millSurface.removedVertices = 0;
      this.millSurface.maxDepthMm = 0;
      this.millSurface.dirty = { minI: 0, minJ: 0, maxI: this.millSurface.nx, maxJ: this.millSurface.ny };
      this.rebuildMillStock();
    } else if (this.voxelMode && this.voxelStock) {
      this.voxelStock.reset();
      if (this.voxelBaselineReady) {
        this.voxelStock.dirtyChunks.clear();
        for (const key of this.voxelChangedMeshes) this.setVoxelChunkMesh(key, this.voxelBaselineGeometries.get(key));
        this.voxelChangedMeshes.clear();
      }
      for (const geometry of this.voxelStaged.values()) geometry?.dispose();
      this.voxelStaged.clear();
      this.voxelDisplayedRemoved = 0;
      this.voxelDisplayedProgress = 0;
      this.invalidate();
      this.rebuildVoxelStock({ budget: this.voxelMeshBudget, timeBudgetMs: this.voxelMeshBudgetMs });
    } else if (this.system === 'turn' && this.turnProfile) {
      this.turnProfile.fill(this.turnStockRadius);
      this.turnStats = { removedSlices: 0, maxDepthMm: 0 };
      this.turnDirty = { minSample: 0, maxSample: this.turnProfile.length - 1 };
      this.rebuildTurnStock();
    }
  }

  removeMillSegment(points, index, fromT, toT, radius, toolIndex = 1) {
    if (this.stockSweepOnly) return false;
    if (points[index]?.noCut) return false;
    if (points[index].rapid || points[index].spindle === 0 || toT <= fromT) return false;
    radius = points[index].toolRadius ?? radius;
    const shape = points[index].toolShape || ((points[index].tool ?? toolIndex) === 2 ? 'ball' : 'flat');
    if (this.voxelMode && this.voxelStock) {
      let changed = false;
      for (const segment of this.voxelSegments(points, index, fromT, toT, radius, toolIndex)) {
        changed = this.voxelStock.cutSegment(...segment) || changed;
      }
      return changed;
    }
    // 没有体素内核时，旧高度场只接受平底刀和球刀，避免把复杂刀具退化成错误包络。
    if (!['flat', 'ball'].includes(shape)) return false;
    const segmentTool = shape === 'ball' ? 2 : 1;
    const first = points[index - 1].p;
    const second = points[index].p;
    if (this.modelAdapter?.workLocal) {
      const stockXYZ = t => {
        // 把球心变换到工件坐标后再取球底，倾斜时球极点与工件 Z 向最低点不同。
        const offset = shape === 'ball' ? radius : 0;
        const p = this.stockPathPoint(points[index - 1], points[index], t, offset);
        return [p.x / MODEL_SCALE, -p.z / MODEL_SCALE, (p.y - this.workOrigin.y) / MODEL_SCALE - offset];
      };
      const steps = this.rotarySubsteps(points[index - 1], points[index], toT - fromT);
      let start = stockXYZ(fromT), changed = false;
      for (let i = 1; i <= steps; i++) {
        const end = stockXYZ(THREE.MathUtils.lerp(fromT, toT, i / steps));
        if (this.removeMillSweep(start, end, radius, segmentTool)) changed = true;
        start = end;
      }
      return changed;
    }
    const interpolate = t => first.map((v, i) => THREE.MathUtils.lerp(v, second[i], t));
    return this.removeMillSweep(interpolate(fromT), interpolate(toT), radius, segmentTool);
  }

  removeMillSweep([x0, y0, z0], [x1, y1, z1], radius, segmentTool) {
    const surface = this.millSurface;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const lengthSquared = dx * dx + dy * dy;
    const minI = Math.max(0, Math.floor((Math.min(x0, x1) - radius - surface.startX) / surface.cellX));
    const maxI = Math.min(surface.nx, Math.ceil((Math.max(x0, x1) + radius - surface.startX) / surface.cellX));
    const minJ = Math.max(0, Math.floor((Math.min(y0, y1) - radius - surface.startY) / surface.cellY));
    const maxJ = Math.min(surface.ny, Math.ceil((Math.max(y0, y1) + radius - surface.startY) / surface.cellY));
    let changed = false;
    for (let j = minJ; j <= maxJ; j++) {
      const y = surface.startY + j * surface.cellY;
      const rowStart = surface.rowStartX?.[j] ?? surface.startX;
      const rowCell = surface.rowCellX?.[j] ?? surface.cellX;
      const collapsedRow = surface.rowStartX && rowCell < 1e-9;
      const rowMin = collapsedRow ? 0 : surface.rowStartX ? Math.max(0,Math.floor((Math.min(x0,x1)-radius-rowStart)/rowCell)) : minI;
      const rowMax = collapsedRow ? surface.nx : surface.rowStartX ? Math.min(surface.nx,Math.ceil((Math.max(x0,x1)+radius-rowStart)/rowCell)) : maxI;
      for (let i = rowMin; i <= rowMax; i++) {
        const x = this.millGridX(i,j);
        const projection = lengthSquared > 1e-12
          ? ((x - x0) * dx + (y - y0) * dy) / lengthSquared
          : 0;
        const nearestT = THREE.MathUtils.clamp(projection, 0, 1);
        const nearestX = x0 + dx * nearestT;
        const nearestY = y0 + dy * nearestT;
        const nearestDistanceSquared = (x - nearestX) ** 2 + (y - nearestY) ** 2;
        if (nearestDistanceSquared > radius ** 2) continue;

        let t;
        if (lengthSquared <= 1e-12) {
          t = z1 < z0 ? 1 : 0;
        } else {
          const lineDistanceSquared = Math.max(0, nearestDistanceSquared - lengthSquared * (nearestT - projection) ** 2);
          const halfSpan = Math.sqrt(Math.max(0, radius ** 2 - lineDistanceSquared) / lengthSquared);
          const firstContact = Math.max(0, projection - halfSpan);
          const lastContact = Math.min(1, projection + halfSpan);
          if (firstContact > lastContact) continue;
          if (segmentTool === 2) {
            const capHeight = Math.sqrt(Math.max(0, radius ** 2 - lineDistanceSquared));
            const slopeT = (z1 - z0) * capHeight /
              (Math.sqrt(lengthSquared) * Math.sqrt(lengthSquared + (z1 - z0) ** 2));
            t = THREE.MathUtils.clamp(projection - slopeT, firstContact, lastContact);
          } else {
            t = z1 < z0 ? lastContact : firstContact;
          }
        }
        const cutX = x0 + dx * t;
        const cutY = y0 + dy * t;
        const distanceSquared = (x - cutX) ** 2 + (y - cutY) ** 2;
        const tipOffset = segmentTool === 2
          ? radius - Math.sqrt(Math.max(0, radius ** 2 - distanceSquared))
          : 0;
        const cutZ = Math.max(-surface.depth, Math.min(0, z0 + (z1 - z0) * t + tipOffset));
        const offset = j * (surface.nx + 1) + i;
        if (cutZ < surface.values[offset] - 1e-5) {
          if (surface.collisionJournal && !surface.collisionJournal.has(offset)) {
            surface.collisionJournal.set(offset, surface.values[offset]);
          }
          if (!surface.collisionJournal && surface.values[offset] >= -1e-4 && cutZ < -1e-4) surface.removedVertices++;
          surface.values[offset] = cutZ;
          if (!surface.collisionJournal) {
            surface.maxDepthMm = Math.max(surface.maxDepthMm, -cutZ);
            this.markMillDirty(i, j);
          }
          changed = true;
        }
      }
    }
    return changed;
  }

  removeTurnSegment(points, index, fromT, toT) {
    if (points[index].rapid || points[index].spindle === 0 || points[index].noCut || toT <= fromT) return false;
    const first = points[index - 1].p;
    const second = points[index].p;
    const x0 = first[0] + (second[0] - first[0]) * fromT;
    const z0 = first[2] + (second[2] - first[2]) * fromT;
    const x1 = first[0] + (second[0] - first[0]) * toT;
    const z1 = first[2] + (second[2] - first[2]) * toT;
    const axialSpan = z1 - z0;
    let changed = false;
    const reduceSample = (sample, radius) => {
      const previous = this.turnProfile[sample];
      if (radius >= previous - 1e-5) return;
      if (previous >= this.turnStockRadius - 1e-4 && radius < this.turnStockRadius - 1e-4) this.turnStats.removedSlices++;
      this.turnProfile[sample] = radius;
      this.turnStats.maxDepthMm = Math.max(this.turnStats.maxDepthMm, this.turnStockRadius - radius);
      this.turnDirty ??= { minSample: sample, maxSample: sample };
      this.turnDirty.minSample = Math.min(this.turnDirty.minSample, sample);
      this.turnDirty.maxSample = Math.max(this.turnDirty.maxSample, sample);
      changed = true;
    };
    if (Math.abs(axialSpan) > 1e-6) {
      for (let sample = 0; sample < this.turnProfile.length; sample++) {
        const z = -this.turnStockLength + sample * this.turnProfileStep;
        const t = (z - z0) / axialSpan;
        if (t < -1e-6 || t > 1 + 1e-6) continue;
        const diameter = x0 + (x1 - x0) * THREE.MathUtils.clamp(t, 0, 1);
        const radius = Math.max(0, diameter / 2);
        reduceSample(sample, radius);
      }
    } else if (x1 < x0) {
      const radius = Math.max(0, x1 / 2);
      const halfWidth = .8;
      for (let sample = 0; sample < this.turnProfile.length; sample++) {
        const z = -this.turnStockLength + sample * this.turnProfileStep;
        if (Math.abs(z - z1) > halfWidth) continue;
        reduceSample(sample, radius);
      }
    }
    return changed;
  }

  voxelSegments(points, index, fromT, toT, radius, toolIndex) {
    const first = points[index - 1], second = points[index];
    if (this.stockSweepOnly || second.noCut || second.rapid || second.spindle === 0 || toT <= fromT) return [];
    const kinematics = this.fiveAxisKinematics();
    fromT = kinematics.motionFraction(second, fromT);
    toT = kinematics.motionFraction(second, toT);
    if (toT <= fromT) return [];
    const number = second.tool ?? toolIndex;
    const geometry = {
      ...second.toolGeometry,
      shape: second.toolShape || (number === 2 ? 'ball' : 'flat'),
      radius: millToolRadius(number, second.toolRadius ?? radius),
    };
    const fiveAxis = this.modelAdapter?.workLocal;
    const poseAt = t => {
      if (second.workSegment) {
        const sampled = kinematics.interpolatePose(first, second, t);
        return { p: sampled.partTip, axis: kinematics.toolDirectionInPart(sampled.rotary) };
      }
      if (!fiveAxis) return { p: first.p.map((value, axis) => THREE.MathUtils.lerp(value, second.p[axis], t)), axis: [0, 0, 1] };
      const { rotary } = kinematics.interpolatePose(first, second, t);
      const scenePoint = this.stockPathPoint(first, second, t);
      const point = [scenePoint.x / MODEL_SCALE, -scenePoint.z / MODEL_SCALE, (scenePoint.y - this.workOrigin.y) / MODEL_SCALE];
      const origin = this.modelAdapter.workLocal(new THREE.Vector3(), rotary);
      const direction = this.modelAdapter.workLocal(new THREE.Vector3(0, 1, 0), rotary).sub(origin).normalize();
      return { p: point, axis: [direction.x, -direction.z, direction.y] };
    };
    const steps = fiveAxis ? this.rotarySubsteps(first, second, toT - fromT) : 1;
    const segments = [];
    let start = poseAt(fromT);
    for (let step = 1; step <= steps; step++) {
      const end = poseAt(THREE.MathUtils.lerp(fromT, toT, step / steps));
      segments.push([start, end, geometry]);
      start = end;
    }
    return segments;
  }

  cancelVoxelGpuBatch({ retire = false } = {}) {
    const backend = this.voxelGpu;
    const task = backend?.task;
    if (backend?.native && (task || retire)) {
      retireNativeVoxelRun(backend.run);
      backend.run = null;
    }
    if (!task) return;
    backend.task = null;
    task.abort();
  }

  nativeVoxelWindow(backend, points, index, fraction, toolIndex) {
    if (backend.clockPoints !== points) {
      // 时间到账本使用解释器名义段时长，与帧率、倍率和段游标分离。
      const time = new Float64Array(points.length);
      for (let i = 1; i < time.length; i++) {
        const duration = points[i].duration;
        time[i] = time[i - 1] + (Number.isFinite(duration) && duration > 0 ? duration : .03);
      }
      backend.clockPoints = points;
      backend.clock = time;
    }
    const timeAt = (i, t) => backend.clock[i] + (t ? (backend.clock[i + 1] - backend.clock[i]) * t : 0);
    const start = this.cutIndex + this.cutT;
    const end = index + fraction;
    const tools = new Set();
    for (let i = this.cutIndex + 1; i <= index + (fraction > 0 ? 1 : 0); i++) tools.add(points[i].tool ?? toolIndex);
    return { programRevision: backend.run.runId, toolRevision: [...tools].join('.'), frameRevision: this.modelId || this.system,
      motionWindowId: `${start}:${end}`, tSimStartS: timeAt(this.cutIndex, this.cutT), tSimEndS: timeAt(index, fraction) };
  }

  queueVoxelGpuBatch(points, target, radius, toolIndex, batchLimit = 24) {
    const backend = this.voxelGpu, stock = this.voxelStock;
    if (!backend?.status?.available || !stock) return false;
    if (backend.task) return true;
    if (performance.now() < (backend.retryAt ?? 0)) return false;
    const trace = backend.native && this.voxelTrace;
    const encodeStart = trace && performance.now();
    let index = this.cutIndex, fraction = this.cutT;
    const segments = [], boundaries = [];
    for (let step = 0; step < Math.min(batchLimit, this.voxelSegmentBudget) && index + fraction < target - 1e-10; step++) {
      const end = Math.min(1, target - index);
      segments.push(...this.voxelSegments(points, index + 1, fraction, end, radius, toolIndex));
      if (end === 1) { index++; fraction = 0; }
      else fraction = end;
      boundaries.push({ index, fraction, length: segments.length });
    }
    let count = boundaries.length, batch = prepareVoxelGpuBatch(stock, segments);
    // 跨越大片毛坯的快进批次超限时，缩短提交范围，保持原顺序并继续使用显卡。
    while (!batch && count > 1) {
      count = Math.ceil(count / 2);
      const boundary = boundaries[count - 1];
      batch = prepareVoxelGpuBatch(stock, segments.slice(0, boundary.length));
    }
    const encoded = trace && { startMs: encodeStart, endMs: performance.now() };
    if (!batch || !backend.native && batch.candidateVoxels < 750_000) {
      trace?.add('encode-no-submit', encodeStart, { ...backend.run?.traceCommit,
        reason: segments.length ? 'no-eligible-batch' : 'no-cut-sweep', target, segmentCount: segments.length }, encoded.endMs);
      // 单段超预算时撤回远端所有权，旧 CPU 才能从最后确认的材料继续。
      if (backend.native && segments.length) this.cancelVoxelGpuBatch({ retire: true });
      return false;
    }
    ({ index, fraction } = boundaries[count - 1]);
    const controller = new AbortController();
    const started = performance.now();
    backend.task = controller;
    backend.target = (index + fraction) / (points.length - 1);
    const isCurrent = () =>
      this.voxelGpu === backend && backend.task === controller && this.voxelStock === stock && this.cutPoints === points;
    const timeout = setTimeout(() => {
      if (backend.native && isCurrent()) {
        // 请求超时后立即归还所有权，迟到的响应无法阻塞本地进度。
        this.cancelVoxelGpuBatch({ retire: true });
        backend.error = '原生材料计算请求超时';
        backend.status = { available: false, reason: backend.error };
        this.invalidate();
      } else controller.abort();
    }, 4000);
    let calculation;
    if (backend.native) {
      backend.run ??= newNativeVoxelRun(backend.native);
      calculation = cutNativeVoxel(stock, backend.run, batch, this.nativeVoxelWindow(backend, points, index, fraction, toolIndex),
        controller.signal, trace, encoded);
    } else calculation = cutVoxelGpu(stock, batch, { signal: controller.signal });
    calculation.then(result => {
      if (!isCurrent() || controller.signal.aborted) return;
      let traceStart = trace && performance.now();
      if (backend.native) {
        validateNativeVoxelDelta(stock, result.masks, result.removed, result.remaining);
        trace?.add('validate-mirror', traceStart, result.traceKey);
        traceStart = trace && performance.now();
      }
      const changed = stock.applyRemovalMasks(backend.native ? result.masks : result, batch);
      if (backend.native) {
        backend.run.version = result.version;
        backend.run.sequence = result.sequence;
        if (trace) {
          backend.run.traceCommit = result.traceKey;
          trace.add('apply-mirror', traceStart, { ...result.traceKey, changed: !!changed,
            removed: String(result.removed), remaining: String(result.remaining) });
        }
      }
      this.cutIndex = index;
      this.cutT = fraction;
      this.cutProgress = (index + fraction) / (points.length - 1);
      this.voxelLastCutMs = performance.now() - started;
      backend.batches++;
      backend.milliseconds += this.voxelLastCutMs;
      if (changed) {
        this.cuttingActivity = true;
        this.spawnChips();
      }
      this.rebuildVoxelStock({ budget: this.voxelMeshBudget, timeBudgetMs: this.voxelMeshBudgetMs });
    }).catch(error => {
      if (!isCurrent()) return;
      if (backend.native) {
        retireNativeVoxelRun(backend.run);
        backend.run = null;
      }
      if (error.status === 429 || backend.native && error.status === 404) {
        // 后端正处理上一批。等待期间继续用 CPU 推进，随后自动恢复 CUDA。
        const retryMs = Number(error.retryAfter) * 1000;
        backend.retryAt = performance.now() + (retryMs > 0 ? THREE.MathUtils.clamp(retryMs, 50, 1000) : 100);
      } else {
        backend.error = error.message;
        backend.status = { available: false, reason: error.message };
      }
    }).finally(() => {
      clearTimeout(timeout);
      if (backend.task === controller) {
        backend.task = null;
        this.invalidate();
      }
    });
    return true;
  }

  updateMaterialRemoval(points, progress, toolIndex = 1, { realtime = false, catchUp = false } = {}) {
    this.cuttingActivity = false;
    if (this.cutPoints !== points || progress < this.cutProgress - 1e-7) {
      this.resetMaterialRemoval(points, toolIndex);
    }
    this.voxelTargetProgress = THREE.MathUtils.clamp(progress, 0, 1);
    if (this.voxelGpu?.task && this.voxelTargetProgress < this.voxelGpu.target - 1e-10) this.cancelVoxelGpuBatch();
    if (this.voxelMode && this.voxelMeshPending()) {
      this.rebuildVoxelStock({ budget: this.voxelMeshBudget, timeBudgetMs: this.voxelMeshBudgetMs });
      if (this.voxelMeshPending()) return this.inspectMaterialRemoval();
    }
    if (points.length < 2) return this.inspectMaterialRemoval();

    const indexAtProgress = this.voxelTargetProgress * (points.length - 1);
    const completed = Math.floor(indexAtProgress);
    const fraction = indexAtProgress - completed;
    const radius = [5, 3, 6][toolIndex - 1] || 5;
    if (this.voxelGpu?.task || (realtime && this.queueVoxelGpuBatch(points, indexAtProgress, radius, toolIndex, catchUp ? 96 : 24))) {
      return this.inspectMaterialRemoval();
    }
    let budget = this.voxelMode ? this.voxelSegmentBudget : Infinity;
    let processedSegments = 0;
    const cutStarted = performance.now();
    let changed = false;
    // 逐段推进游标，并以耗时预算让暂停、拖动和回放都能在后续帧继续处理。
    while (budget > 0 && (processedSegments === 0 || !this.voxelMode || performance.now() - cutStarted < this.voxelCutBudgetMs) &&
      (this.cutIndex < completed || (this.cutIndex === completed && fraction > this.cutT && completed < points.length - 1))) {
      processedSegments++;
      const index = this.cutIndex < completed ? this.cutIndex + 1 : completed + 1;
      const fromT = this.cutT;
      const toT = this.cutIndex < completed ? 1 : fraction;
      if (toT <= fromT + 1e-12) {
        if (this.cutIndex < completed) { this.cutIndex++; this.cutT = 0; continue; }
        break;
      }
      changed = this.system !== 'turn'
        ? this.removeMillSegment(points, index, fromT, toT, radius, toolIndex) || changed
        : this.removeTurnSegment(points, index, fromT, toT) || changed;
      if (this.cutIndex < completed) {
        this.cutIndex++;
        this.cutT = 0;
      } else {
        this.cutT = toT;
      }
      if (Number.isFinite(budget)) budget--;
    }
    this.voxelLastCutMs = performance.now() - cutStarted;
    this.cutProgress = (this.cutIndex + this.cutT) / Math.max(1, points.length - 1);
    if (changed) {
      if (this.system === 'turn') this.rebuildTurnStock();
      else if (!this.voxelMode) this.rebuildMillStock();
      this.cuttingActivity = true;
      this.spawnChips();
    }
    if (this.voxelMode) this.rebuildVoxelStock({ budget: this.voxelMeshBudget, timeBudgetMs: this.voxelMeshBudgetMs });
    return this.inspectMaterialRemoval();
  }

  flushMaterialRemoval() {
    if (!this.voxelMode || !this.cutPoints) return this.inspectMaterialRemoval();
    return this.updateMaterialRemoval(this.cutPoints, this.voxelTargetProgress, this.cutTool || 1, { realtime: true });
  }

  voxelMeshPending() {
    return (this.voxelStock?.dirtyChunks.size || 0) + this.voxelStaged.size;
  }

  flushMaterialDisplay() {
    if (!this.voxelMode || !this.voxelStock) return this.inspectMaterialRemoval();
    this.rebuildVoxelStock({ budget: Infinity, timeBudgetMs: Infinity });
    return this.inspectMaterialRemoval();
  }

  exportMaterialState() {
    if (!this.voxelMode || !this.voxelStock) throw new Error('当前毛坯没有可保存的材料内核');
    this.flushMaterialDisplay();
    return this.voxelStock.exportState();
  }

  preflightMaterialState(snapshot, config, preparedStock = null) {
    if (snapshot?.backend !== 'sparse-voxel-v1') throw new Error('工作区材料后端与当前模拟器不兼容');
    const validator = preparedStock || new SparseVoxelStock(config);
    validator.validateState(snapshot);
    return true;
  }

  restoreMaterialState(snapshot, { points = [], progress = 0, toolIndex = 1 } = {}) {
    if (!this.voxelMode || !this.voxelStock || !this.voxelBaselineReady) throw new Error('毛坯基准网格尚未完成，不能恢复材料断点');
    this.voxelStock.validateState(snapshot);
    this.cancelVoxelGpuBatch({ retire: true });
    if (this.voxelTrace) this.voxelTrace.displayed = null;
    for (const geometry of this.voxelStaged.values()) geometry?.dispose();
    this.voxelStaged.clear();
    for (const key of this.voxelChangedMeshes) this.setVoxelChunkMesh(key, this.voxelBaselineGeometries.get(key));
    this.voxelChangedMeshes.clear();
    this.voxelStock.reset();
    this.voxelStock.dirtyChunks.clear();
    const prepared = this.voxelStock.validateState(snapshot);
    this.voxelStock.importState(prepared);
    const cursor = THREE.MathUtils.clamp(Number(progress) || 0, 0, 1) * Math.max(0, points.length - 1);
    this.cutPoints = points;
    this.cutTool = toolIndex;
    this.cutIndex = Math.floor(cursor);
    this.cutT = cursor - this.cutIndex;
    this.cutProgress = Number(progress) || 0;
    this.voxelTargetProgress = this.cutProgress;
    this.voxelDisplayedProgress = this.cutProgress;
    this.voxelDisplayedRemoved = 0;
    this.cuttingActivity = false;
    this.cuttingActive = false;
    this.rebuildVoxelStock({ budget: Infinity, timeBudgetMs: Infinity });
    this.voxelDisplayedRemoved = this.voxelStock.removedVoxels;
    this.voxelDisplayedProgress = this.cutProgress;
    this.invalidate();
    return this.inspectMaterialRemoval();
  }

  inspectMaterialRemoval() {
    if (this.voxelMode && this.voxelStock) {
      const stats = this.voxelStock.stats();
      return {
        shape: this.stockShape || 'box',
        sweepOnly: !!this.stockSweepOnly,
        voxelMode: true,
        voxelResolutionMm: stats.resolutionMm,
        voxelChunkSize: stats.chunkSize,
        stockFitsPath: this.stockFitsPath,
        removedVoxels: stats.removedVoxels,
        removedVolumeMm3: stats.removedVolumeMm3,
        displayedRemovedVoxels: this.voxelDisplayedRemoved,
        displayedRemovedVolumeMm3: this.voxelDisplayedRemoved * stats.resolutionMm ** 3,
        displayedProgress: this.voxelDisplayedProgress,
        meshPending: this.voxelMeshPending(),
        dirtyChunks: stats.dirtyChunks,
        cutSegments: stats.cutSegments,
        cutSamples: stats.cutSamples,
        materialVoxels: stats.materialVoxels,
        cutProgress: this.cutProgress,
        targetProgress: this.voxelTargetProgress,
        cutWorkMs: this.voxelLastCutMs,
        meshWorkMs: this.voxelLastMeshMs,
        gpuAvailable: !!this.voxelGpu?.status?.available,
        gpuError: this.voxelGpu?.error ?? null,
        gpuDevice: this.voxelGpu?.status?.device ?? null,
        gpuPending: !!this.voxelGpu?.task,
        gpuBatches: this.voxelGpu?.batches ?? 0,
        gpuMilliseconds: this.voxelGpu?.milliseconds ?? 0,
        materialBackend: this.voxelGpu?.native && this.voxelGpu.status?.available ? this.voxelGpu.native : null,
        nativeStockId: this.voxelGpu?.run?.stockId ?? null,
        nativeStockVersion: this.voxelGpu?.run?.version ?? null,
        pendingSegments: Math.max(0, Math.ceil((this.voxelTargetProgress - this.cutProgress) * Math.max(0, (this.cutPoints?.length || 1) - 1) - 1e-8)),
      };
    }
    if (this.system !== 'turn' && this.millSurface) {
      return {
        shape: this.stockShape || 'box',
        sweepOnly: !!this.stockSweepOnly,
        voxelMode: false,
        stockFitsPath: this.stockFitsPath,
        removedVertices: this.millSurface.removedVertices,
        maxDepthMm: this.millSurface.maxDepthMm,
        surfaceCellMm: Math.max(this.millSurface.cellX, this.millSurface.cellY),
        cutProgress: this.cutProgress,
      };
    }
    if (this.turnProfile) {
      return {
        stockFitsPath: this.stockFitsPath,
        removedVertices: this.turnStats.removedSlices,
        maxDepthMm: this.turnStats.maxDepthMm,
        minimumDiameterMm: (this.turnStockRadius - this.turnStats.maxDepthMm) * 2,
        cutProgress: this.cutProgress,
      };
    }
    return { shape: this.stockShape || 'box', sweepOnly: !!this.stockSweepOnly, voxelMode: false,
      stockFitsPath: this.stockFitsPath, removedVertices: 0, maxDepthMm: 0, cutProgress: 0 };
  }

  inspectTurningToolSweep(first, last, { cutting = true } = {}) {
    const method = 'sampled-turn-profile';
    if (!this.turnProfile || !this.turnToolHolder) return { status: 'unavailable', reason: '当前车削轮廓或刀具几何不可用', method };
    const start = first.p, end = last.p;
    const distance = Math.hypot((end[0] - start[0]) / 2, end[2] - start[2]);
    if (!distance) return { status: 'clear', method };
    const length = this.turnStockLength, step = this.turnProfileStep;
    const components = ['lathe-tool-bar', 'lathe-tool-clamp'].map((name, index) => {
      const mesh = this.turnToolHolder.getObjectByName(name);
      const { width, height, depth, radius } = mesh.geometry.parameters;
      const position = mesh.position.toArray(), dimensions = [width, height, depth];
      return { component: index === 0 ? 'turn-tool-bar' : 'turn-tool-clamp', rounding: radius / MODEL_SCALE,
        min: position.map((value, axis) => (value - dimensions[axis] / 2) / MODEL_SCALE),
        max: position.map((value, axis) => (value + dimensions[axis] / 2) / MODEL_SCALE) };
    });
    if (!turningSweepMayReachStock(start, end, components, length, this.turnStockRadius)) return { status: 'clear', method };

    // 刀杆跟随刀刃进入刚加工的区域。用副本逐步切削，避免使用过时轮廓误报。
    const canCut = cutting && !last.rapid && !last.noCut && last.spindle !== 0;
    const probe = canCut ? {
      turnProfile: this.turnProfile.slice(), turnStockLength: length, turnProfileStep: step,
      turnStockRadius: this.turnStockRadius, turnStats: { removedSlices: 0, maxDepthMm: 0 },
    } : this;
    const sampleCount = Math.max(1, Math.ceil(distance / .25));
    const points = [first, last];
    for (let index = 0; index <= sampleCount; index++) {
      const fraction = index / sampleCount;
      if (canCut && index > 0) this.removeTurnSegment.call(probe, points, 1, (index - 1) / sampleCount, fraction);
      const point = start.map((value, axis) => THREE.MathUtils.lerp(value, end[axis], fraction));
      const contact = inspectTurningProfileContact(probe.turnProfile, length, step, point, components);
      if (contact) return { status: 'collision', method, fraction, sampleIndex: index, sampleCount,
        collision: { target: 'turn-stock', contacts: [contact], profileStepMm: step } };
    }
    return { status: 'clear', method };
  }

  inspectTurnClearance() {
    if (this.system !== 'turn') return null;
    this.scene.updateMatrixWorld(true);
    const bounds = object => new THREE.Box3().setFromObject(object);
    const intersects = (first, second) => first.intersectsBox(second);
    const stockBounds = bounds(this.stockMesh);
    const holderBounds = bounds(this.turnToolHolder);
    const seatBounds = bounds(this.axes.turret.userData.toolSeat);
    const overlapsVolume = (first, second) => ['x', 'y', 'z'].every(axis =>
      Math.min(first.max[axis], second.max[axis]) - Math.max(first.min[axis], second.min[axis]) > .05);
    const turretParts = [];
    this.axes.turret.traverse(object => {
      if (!object.isMesh) return;
      let parent = object;
      while (parent && parent !== this.tool && parent !== this.axes.turret) parent = parent.parent;
      if (parent !== this.tool) turretParts.push(object);
    });
    // 刀杆位于切削刃后方，按已加工的轴向轮廓检查；刀架主体则对整块毛坯检查。
    const profileIntersection = box => {
      const closestY = THREE.MathUtils.clamp(this.stockCenter.y, box.min.y, box.max.y);
      const closestZ = THREE.MathUtils.clamp(0, box.min.z, box.max.z);
      const radialDistance = Math.hypot(closestY - this.stockCenter.y, closestZ);
      for (let sample = 0; sample < this.turnProfile.length; sample++) {
        const axial = this.workOrigin.x + (-this.turnStockLength + sample * this.turnProfileStep) * MODEL_SCALE;
        if (axial <= box.min.x + .05 || axial >= box.max.x - .05) continue;
        if (radialDistance < this.turnProfile[sample] * MODEL_SCALE - .05) return true;
      }
      return false;
    };
    const turretStockIntersections = turretParts.filter(part => overlapsVolume(bounds(part), stockBounds)).map(part => part.name || part.geometry.type);
    const holderParts = [];
    this.turnToolHolder.traverse(object => { if (object.isMesh) holderParts.push(object); });
    const doorBounds = this.axes.doors.children.map(bounds);
    const doorEnclosureIntersections = doorBounds.flatMap((door, index) => this.shell.children
      .filter(part => door.intersectsBox(bounds(part)))
      .map(() => index));
    const expectedTip = this.world(this.currentPoint || [0, 0, 0]);
    const actualTip = this.tool.localToWorld(new THREE.Vector3());
    const chuckFaceX = this.machine.userData.chuckFaceX;
    const stockBackX = this.workOrigin.x - this.turnStockLength * MODEL_SCALE;
    const jawInnerRadii = this.axes.chuck.userData.jaws.map(jaw => {
      const contact = jaw.localToWorld(new THREE.Vector3(-177, 84, 0));
      return Math.hypot(contact.y - this.stockCenter.y, contact.z);
    });
    const millingResiduals = [];
    this.machine.traverse(part => { if (part.name.startsWith('mill-')) millingResiduals.push(part.name); });
    return {
      toolTipError: actualTip.distanceTo(expectedTip),
      toolMountedToTurret: this.tool.parent === this.axes.turret,
      toolLocalMountError: this.tool.position.length() + this.tool.rotation.toArray().slice(0, 3).reduce((sum, value) => sum + Math.abs(value), 0),
      stockAxisOffset: Math.hypot(this.stockCenter.y - this.machine.userData.chuckAxisY, this.stockCenter.z),
      toolHolderStockIntersection: holderParts.some(part => profileIntersection(bounds(part))),
      turretSeatStockIntersection: overlapsVolume(seatBounds, stockBounds),
      turretStockIntersections,
      turretPartsChecked: turretParts.length,
      millingResiduals,
      chuckAxisOffset: this.axes.chuck.position.distanceTo(new THREE.Vector3(0, this.machine.userData.chuckAxisY, 0)),
      toolSeatContactGap: holderBounds.min.y - seatBounds.max.y,
      doorEnclosureIntersections: [...new Set(doorEnclosureIntersections)],
      chuckGripLength: Math.max(0, chuckFaceX - stockBackX),
      chuckJawRadialClearance: Math.min(...jawInnerRadii) - this.turnStockRadius * MODEL_SCALE,
    };
  }

  inspectMillClearance() {
    if (this.system === 'turn') return null;
    const nonCuttingToolStock = this.inspectNonCuttingToolStockCollision();
    if (this.modelAdapter) return { ...this.modelAdapter.inspectClearance(this.modelSyncState()), nonCuttingToolStock };
    this.scene.updateMatrixWorld(true);
    const box = object => new THREE.Box3().setFromObject(object);
    const toolParts = [];
    const rotorParts = [];
    const spindleParts = [];
    const housingParts = [];
    const stockParts = [];
    const tableParts = [];
    this.tool.traverse(object => { if (object.isMesh) toolParts.push(object); });
    this.axes.rotor.traverse(object => { if (object.isMesh) rotorParts.push(object); });
    this.axes.spindle.traverse(object => {
      if (object.isMesh) spindleParts.push(object);
      if (object.isMesh && !rotorParts.includes(object)) housingParts.push(object);
    });
    this.stock.traverse(object => { if (object.isMesh && !object.userData.fixture) stockParts.push(object); });
    this.axes.table.traverse(object => { if (object.isMesh) tableParts.push(object); });
    const intersections = (left, right) => {
      const hits = [];
      for (const first of left) {
        const firstBox = box(first);
        for (const second of right) {
          const secondBox = box(second);
          const depth = Math.min(firstBox.max.x, secondBox.max.x) - Math.max(firstBox.min.x, secondBox.min.x);
          const height = Math.min(firstBox.max.y, secondBox.max.y) - Math.max(firstBox.min.y, secondBox.min.y);
          const width = Math.min(firstBox.max.z, secondBox.max.z) - Math.max(firstBox.min.z, secondBox.min.z);
          if (Math.min(depth, height, width) > 0.05) hits.push(second.name || second.geometry.type);
        }
      }
      return hits;
    };
    const toolBounds = box(this.tool);
    const stockBounds = new THREE.Box3();
    for (const part of stockParts) stockBounds.expandByObject(part);
    const spindleBounds = box(this.axes.spindle);
    const tableTop = this.axes.table.position.y + 28;
    return {
      spindleHousingIntersections: intersections(toolParts, housingParts),
      spindleRotorIntersections: intersections(toolParts, rotorParts),
      spindleStockIntersections: intersections(spindleParts, stockParts),
      spindleTableIntersections: intersections(spindleParts, tableParts),
      toolMountGap: this.axes.spindle.position.y + this.axes.spindle.userData.noseY - toolBounds.max.y,
      spindleRoofClearance: box(this.machine.userData.roof).min.y - spindleBounds.max.y,
      stockTableGap: stockBounds.min.y - tableTop,
      toolTableClearance: toolBounds.min.y - tableTop,
      toolTipY: this.tool.position.y,
      stockTopY: this.workOrigin.y,
      nonCuttingToolStock,
    };
  }

  inspectNonCuttingToolStockCollision({ margin = 0 } = {}) {
    if (this.system === 'mill' && this.millSurface) {
      const p = this.stock.worldToLocal(this.tool.getWorldPosition(new THREE.Vector3()));
      return inspectHeightFieldToolStock(this.millSurface,
        [p.x / MODEL_SCALE, -p.z / MODEL_SCALE, (p.y - this.workOrigin.y) / MODEL_SCALE], this.tool.userData.nonCuttingProfile, margin);
    }
    if (!this.voxelMode || !this.voxelStock || !this.tool.userData.nonCuttingProfile?.length) {
      return { status: 'unavailable', reason: '当前毛坯或刀具没有可检查的非切削体素几何' };
    }
    if (!this.voxelBaselineReady) return { status: 'unavailable', reason: '毛坯体素基准尚未完成' };

    // 两个刚体的祖先变换已足够定位接触，扫掠每一步不需要更新全机的显示网格。
    this.stock.updateWorldMatrix(true, false);
    this.tool.updateWorldMatrix(true, false);
    return inspectToolStockContacts({ voxelStock: this.voxelStock, stockMatrixWorld: this.stock.matrixWorld,
      toolMatrixWorld: this.tool.matrixWorld, workOriginSceneY: this.workOrigin.y,
      components: this.tool.userData.nonCuttingProfile, margin });
  }

  inspectNonCuttingToolSweep(first, last, { spatialStepMm, maximumSamples = 100000, interpolatePose, cutting = false } = {}) {
    const fixtures = this.fixtureBoxes || [];
    const checkStock = this.voxelMode && !!this.voxelStock;
    const checkMillSurface = this.system === 'mill' && !!this.millSurface;
    if (!checkStock && !checkMillSurface && !fixtures.length) return { status: 'unavailable', reason: '当前毛坯没有可用的碰撞材料状态' };
    if (checkStock && !this.voxelBaselineReady) return { status: 'unavailable', reason: '毛坯体素基准尚未完成' };
    if (!this.tool.userData.nonCuttingProfile?.length) return { status: 'unavailable', reason: '当前刀具没有非切削碰撞几何' };
    if (!first?.p || !last?.p || !first.p.every(Number.isFinite) || !last.p.every(Number.isFinite)) {
      throw new Error('碰撞扫掠需要有限的起点和终点');
    }
    const edges = this.tool.userData.fixtureCuttingProfile || [];
    const components = fixtures.length ? [...edges, ...this.tool.userData.nonCuttingProfile] : [];
    if (fixtures.length && !edges.length) return { status: 'unavailable', reason: '当前刀具没有切削刃外形' };
    let linearFixtureSweep = null;
    if (this.system === 'mill' && !checkStock) {
      const tipInStock = point => new THREE.Vector3(point[0] - this.fixtureOrigin.x / MODEL_SCALE,
        point[1] + this.fixtureOrigin.z / MODEL_SCALE, point[2] + (this.toolChange?.offsetY || 0) / MODEL_SCALE);
      if (fixtures.length) {
        const fixtureSweep = inspectLinearFixtureSweep(fixtures, tipInStock(first.p), tipInStock(last.p), components);
        if (fixtureSweep.status !== 'clear') {
          if (!checkMillSurface) return fixtureSweep;
          linearFixtureSweep = fixtureSweep;
        } else if (!checkMillSurface) return fixtureSweep;
      }
    }
    interpolatePose ??= checkMillSurface
      ? ((start, end, fraction) => ({ point: start.p.map((value, axis) => THREE.MathUtils.lerp(value, end.p[axis], fraction)), rotary: {} }))
      : this.fiveAxisKinematics().interpolatePose;
    const defaultStep = checkMillSurface ? Math.min(this.millSurface.cellX, this.millSurface.cellY) / 2
      : (this.voxelStock?.resolution || 1) / 2;
    const step = Number.isFinite(spatialStepMm) && spatialStepMm > 0 ? spatialStepMm : defaultStep;
    const linearTravel = Math.hypot(...last.p.map((value, axis) => value - first.p[axis]));
    const rotaryDelta = ['A', 'B', 'C'].reduce((sum, axis) =>
      sum + Math.abs((last.rotary?.[axis] || 0) - (first.rotary?.[axis] || 0)), 0);
    const reach = Math.max(...(this.tool.userData.nonCuttingProfile || []).map(component => component.upper), 0);
    const stockRadius = Math.hypot(this.stockDimensions[0] / 2, this.stockDimensions[1] / 2);
    if (fixtures.length && rotaryDelta > 0 && typeof this.modelAdapter?.fixturePivotOffsetMm !== 'function') {
      return { status: 'unavailable', reason: '当前机床缺少夹具回转中心数据，无法检查旋转扫掠' };
    }
    const fixtureRadius = fixtures.length && rotaryDelta > 0 ? this.modelAdapter.fixturePivotOffsetMm(this.workOrigin) +
      fixtures.reduce((max, box) => Math.max(max, box.center.length() + box.halfSize.length()), 0) : 0;
    const angularTravel = rotaryDelta * Math.PI / 180 * (Math.max(stockRadius, fixtureRadius) + reach);
    const sampleCount = fixtures.length ? Math.max(1, Math.ceil((linearTravel + angularTravel) / step))
      : Math.max(1, Math.ceil(linearTravel / step), Math.ceil(angularTravel / step));
    if (sampleCount > maximumSamples) {
      throw new Error(`碰撞扫掠需要 ${sampleCount} 个姿态样本，超过上限 ${maximumSamples}`);
    }

    const savedPoint = [...(this.currentPoint || first.p)];
    const savedRotary = { ...this.currentRotary };
    const savedPreviousRotary = { ...this.previousRotary };
    const margin = (linearTravel + angularTravel) / (2 * sampleCount);
    const canPreviewMillCut = checkMillSurface && cutting && !this.stockSweepOnly && !last.rapid && !last.noCut &&
      Number.isFinite(last.spindle) && last.spindle !== 0 && ['flat', 'ball'].includes(last.toolShape || this.tool.userData.shape);
    const surface = canPreviewMillCut ? this.millSurface : null;
    const journal = surface ? new Map() : null;
    const previousJournal = surface?.collisionJournal;
    if (surface?.collisionJournal) throw new Error('高度场碰撞预测不支持嵌套事务');
    if (surface) surface.collisionJournal = journal;
    try {
      let previousFraction = 0;
      for (let index = 0; index <= sampleCount; index++) {
        const fraction = index / sampleCount;
        if (journal && index > 0) {
          const toolIndex = Number.isInteger(last.tool) ? last.tool : (this.mountedTool || 1);
          const radius = last.toolRadius ?? this.tool.userData.radius ?? this.tool.userData.profile?.radius ?? 0;
          this.removeMillSegment([first, last], 1, previousFraction, fraction, radius, toolIndex);
        }
        const pose = interpolatePose(first, last, fraction);
        this.setPosition(pose.point, pose.rotary);
        let collision;
        if (fixtures.length && (checkStock || !checkMillSurface)) {
          // 用实际刀具和工作台姿态换算到工件毫米系，保留换刀抬升和刀长。
          this.stock.updateWorldMatrix(true, false);
          this.tool.updateWorldMatrix(true, false);
          const matrix = new THREE.Matrix4().copy(this.stock.matrixWorld).invert().multiply(this.tool.matrixWorld);
          const tip = new THREE.Vector3().setFromMatrixPosition(matrix).sub(this.fixtureOrigin);
          tip.set(tip.x / MODEL_SCALE, -tip.z / MODEL_SCALE, tip.y / MODEL_SCALE);
          const direction = new THREE.Vector3(0, 1, 0).transformDirection(matrix);
          direction.set(direction.x, -direction.z, direction.y);
          collision = inspectFixtureContacts(fixtures, tip, direction, components, margin);
        }
        if ((checkStock || checkMillSurface) && collision?.status !== 'collision') {
          collision = this.inspectNonCuttingToolStockCollision({ margin });
          if (checkMillSurface && collision.status === 'collision') {
            collision = { ...collision, target: 'mill-stock',
              surfaceResolutionMm: Math.min(this.millSurface.cellX, this.millSurface.cellY) };
          }
        }
        if (collision.status !== 'clear') {
          if (linearFixtureSweep && linearFixtureSweep.fraction <= fraction) {
            return { ...linearFixtureSweep, sampleCount };
          }
          return { status: collision.status, reason: collision.reason,
            method: checkMillSurface ? 'sampled-heightfield-sweep' : 'sampled-pose-sweep', fraction, sampleIndex: index,
            sampleCount, collision };
        }
        previousFraction = fraction;
      }
      if (linearFixtureSweep) return { ...linearFixtureSweep, sampleCount };
      return { status: 'clear', method: checkMillSurface ? 'sampled-heightfield-sweep' : 'sampled-pose-sweep', sampleCount };
    } finally {
      if (journal) {
        for (const [offset, value] of journal) surface.values[offset] = value;
        surface.collisionJournal = previousJournal;
        if (previousJournal === undefined) delete surface.collisionJournal;
      }
      this.setPosition(savedPoint, savedRotary);
      this.previousRotary = savedPreviousRotary;
    }
  }

  setPath(points, { preserveMaterial = false, preservePreview = false } = {}) {
    if (preserveMaterial) {
      this.cancelVoxelGpuBatch({ retire: true });
      if (this.voxelTrace) this.voxelTrace.displayed = null;
      // MDI/M6 只替换待执行轨迹，不应清空当前毛坯已经加工出的高度场。
      this.cutPoints = points;
      this.cutProgress = 0;
      this.cutIndex = 0;
      this.cutT = 0;
      this.voxelTargetProgress = 0;
      this.voxelDisplayedProgress = 0;
      this.cuttingActivity = false;
      this.cuttingActive = false;
    } else {
      this.resetMaterialRemoval(points, this.cutTool || 1);
    }
    if (preservePreview) return;
    this.clear(this.path);
    if (!this.workOrigin || !points.length) return;
    const stride = Math.max(1, Math.ceil((points.length - 1) / 12000));
    const vertices = [];
    if (this.modelAdapter?.workLocal) {
      vertices.push(this.stockPathPoint(points[0], points[0], 0));
      for (let i = 1; i < points.length; i++) {
        if (stride > 1 && i % stride !== 0 && i !== points.length - 1) continue;
        if (stride > 1) {
          vertices.push(this.stockPathPoint(points[i], points[i], 0));
          continue;
        }
        const count = this.rotarySubsteps(points[i - 1], points[i]);
        for (let step = 1; step <= count; step++)
          vertices.push(this.stockPathPoint(points[i - 1], points[i], step / count));
      }
    } else for (let i = 0; i < points.length; i++) {
      if (!(i % stride) || i === points.length - 1) vertices.push(this.world(points[i].p));
    }
    const geometry = new THREE.BufferGeometry().setFromPoints(vertices);
    this.path.add(new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0xb74347, opacity: .86, transparent: true })));
  }

  fit(view = 'iso') {
    if (this.controllerFrame) this.releaseControllerView();
    this.view = view;
    if (this.modelAdapter) {
      const bounds = new THREE.Box3().setFromObject(this.machine);
      const target = bounds.getCenter(new THREE.Vector3());
      const size = bounds.getSize(new THREE.Vector3());
      const directions = { iso: [1.05, .62, 1.5], front: [0, .1, 2.2], top: [.01, 2.2, .01], left: [-2.1, .12, .05], right: [2.1, .12, .05], rear: [0, .12, -2.1] };
      const distance = Math.max(size.y, size.x / this.camera.aspect) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.35;
      this.controls.target.copy(target);
      this.camera.position.copy(target).add(new THREE.Vector3(...(directions[view] || directions.iso)).normalize().multiplyScalar(distance));
      this.controls.update();
      this.camera.updateMatrixWorld(true);
      if (document.querySelector('#drawer.cnc-drawer[open]')) this.frameForController();
      return;
    }
    const mobile = this.container.clientWidth < 650;
    const target = this.system === 'turn' ? new THREE.Vector3(0, -5, 0) : new THREE.Vector3(0, 80, 0);
    const distance = mobile
      ? (this.system === 'turn' ? 4900 : 5300)
      : (this.system === 'turn' ? 4100 : 4300);
    const directions = {
      iso: new THREE.Vector3(1.05, .62, 1.5),
      front: new THREE.Vector3(0, .1, 2.2),
      top: new THREE.Vector3(.01, 2.2, .01),
      left: new THREE.Vector3(-2.1, .12, .05),
      right: new THREE.Vector3(2.1, .12, .05),
      rear: new THREE.Vector3(0, .12, -2.1),
    };
    this.controls.target.copy(target);
    this.camera.position.copy(target).add(directions[view]?.clone().normalize().multiplyScalar(distance) || directions.iso.clone().normalize().multiplyScalar(distance));
    this.controls.update();
    this.camera.updateMatrixWorld(true);
    if (document.querySelector('#drawer.cnc-drawer[open]')) this.frameForController();
  }

  frameForController() {
    if (!this.container.clientWidth || !this.container.clientHeight) return;
    if (!this.controllerFrame) {
      this.controllerFrame = {
        position: this.camera.position.clone(),
        target: this.controls.target.clone(),
        view: this.view,
        machineMode: this.machineMode,
        aspect: this.camera.aspect,
      };
      this.setMachineMode('transparent');
    }
    this.controllerToolFocus = false;
    this.resize();
  }

  releaseControllerView() {
    if (!this.controllerFrame) return;
    this.camera.position.copy(this.controllerFrame.position);
    this.controls.target.copy(this.controllerFrame.target);
    this.view = this.controllerFrame.view;
    this.setMachineMode(this.controllerFrame.machineMode);
    this.controllerFrame = null;
    this.controllerToolFocus = false;
    this.camera.clearViewOffset();
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = damping;
    this.camera.updateMatrixWorld(true);
    this.resize();
  }

  focusTool() {
    this.controllerToolFocus = true;
    this.machine.updateMatrixWorld(true);
    const direction = new THREE.Vector3(.7, .6, 1.5).normalize();
    const tip = this.tool.localToWorld(new THREE.Vector3());
    this.controls.target.copy(tip);
    let distance = this.system === 'turn' ? 1150 : 930;
    if (this.modelAdapter?.tableFrame) {
      // 近景同时容纳整个 C 盘和鼻端。每次打开均按实际侧栏宽度重算。
      const region = new THREE.Box3().setFromObject(this.axes.cPlate);
      region.expandByPoint(this.axes.spindle.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 240, 0)));
      region.getCenter(this.controls.target);
      const span = region.getSize(new THREE.Vector3());
      const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2);
      distance = Math.max(span.y + .35 * span.z, (span.x + .23 * span.z) / this.camera.aspect)
        * .64 / Math.tan(halfFov) + span.z * .43;
    }
    this.camera.position.copy(this.controls.target).add(direction.multiplyScalar(distance));
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = damping;
    this.camera.updateMatrixWorld(true);
  }

  restoreControllerFrame() {
    this.controllerToolFocus = false;
    this.resize();
  }

  setCuttingActive(active) {
    this.cuttingActive = !!active;
  }

  zoom(factor) {
    const direction = this.camera.position.clone().sub(this.controls.target);
    direction.setLength(THREE.MathUtils.clamp(direction.length() * factor, this.controls.minDistance, this.controls.maxDistance));
    this.camera.position.copy(this.controls.target).add(direction);
    this.controls.update();
  }

  setMachineMode(mode) {
    this.invalidate();
    this.machineMode = mode;
    this.modelAdapter?.setMachineMode(mode);
    if (!this.shell) return;
    this.shell.visible = mode !== 'hidden';
    const transparent = mode === 'transparent';
    for (const material of this.shellMaterials) {
      material.transparent = transparent || material.userData.shellTransparent;
      material.opacity = transparent ? .16 : material.userData.shellOpacity;
      material.depthWrite = !transparent && !material.userData.shellTransparent;
      material.needsUpdate = true;
    }
  }

  setDoorOpen(open) {
    if (!this.axes?.doors) return;
    this.doorOpen = open;
    if (this.modelAdapter) { this.modelAdapter.setDoorOpen(open); return; }
    for (const door of this.axes.doors.children) {
      const direction = door.userData.homeX < 0 ? -1 : 1;
      door.userData.targetX = door.userData.homeX + (open ? direction * 880 : 0);
    }
  }

  setSpindleRunning(running) { this.spindleRunning = running; }

  setSpindleDirection(direction) { this.spindleDirection = direction < 0 ? -1 : 1; }

  setCoolant(enabled) {
    if (this.coolantOn !== enabled) this.invalidate();
    this.coolantOn = enabled;
    this.coolantJet.visible = enabled;
  }

  setWorkLight(enabled) {
    if (this.workLightOn !== enabled) this.invalidate();
    this.workLightOn = enabled;
    this.workLight.intensity = enabled ? 3.2 : 0;
  }

  setSpindleSpeed(rpm) { this.spindleRpm = THREE.MathUtils.clamp(rpm, 0, 10000); }

  wireframe(enabled) {
    this.invalidate();
    this.wireframeEnabled = !!enabled;
    this.voxelMaterial.wireframe = enabled;
    this.modelAdapter?.wireframe(enabled);
    for (const material of [...this.machineMaterials.values(), ...this.shellMaterials]) material.wireframe = enabled;
  }

  pick(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2((clientX - rect.left) / rect.width * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, this.camera);
    const targets = [this.machine, this.stock, this.tool].filter(group => group.visible);
    const hit = raycaster.intersectObjects(targets, true).find(item => item.object.isMesh);
    return hit?.point || null;
  }

  setMeasurement(start, end) {
    this.clear(this.measurement);
    const geometry = new THREE.BufferGeometry().setFromPoints([start, end]);
    this.measurement.add(new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0x147d83, linewidth: 2 })));
    for (const point of [start, end]) {
      const marker = new THREE.Mesh(new THREE.SphereGeometry(9, 20, 14), new THREE.MeshStandardMaterial({ color: 0x147d83, emissive: 0x0b4445 }));
      marker.position.copy(point);
      marker.userData.ownedMaterial = true;
      this.measurement.add(marker);
    }
    return start.distanceTo(end) / this.measureScale;
  }

  clearMeasurement() { this.clear(this.measurement); }
}
