import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

// 场景接收NC线性几何点，并用有限分辨率展示切削结果。
const MODEL_SCALE = 2.1;
// 常用毛坯使用0.4 mm高度场；超大毛坯按面积自适应放宽采样以控制顶点数。
const MILL_SURFACE_MIN_CELL_MM = 0.4;
const MILL_SURFACE_MAX_VERTICES = 220_000;
const TURN_PROFILE_STEP_MM = 0.5;
const LATHE_SEGMENTS = 128;

function cuttingBounds(points, axes) {
  const positions = [];
  const bounds = Object.fromEntries(axes.map(axis => [axis, [Infinity, -Infinity]]));
  for (let index = 1; index < points.length; index++) {
    if (points[index].rapid) continue;
    positions.push(points[index - 1].p, points[index].p);
  }
  if (!positions.length) return null;
  for (const point of positions) {
    axes.forEach((axis, index) => {
      bounds[axis][0] = Math.min(bounds[axis][0], point[index]);
      bounds[axis][1] = Math.max(bounds[axis][1], point[index]);
    });
  }
  return bounds;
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
    this.renderer.render(this.scene, this.camera);
  }

  animateMachine(delta) {
    let moving = this.spindleRunning && this.spindleRpm > 0;
    const angularSpeed = delta * Math.PI * 2 * this.spindleRpm / 60 * .13 * this.spindleDirection;
    if (this.spindleRunning && this.axes?.rotor) this.axes.rotor.rotation.y += angularSpeed;
    if (this.spindleRunning && this.axes?.chuck) this.axes.chuck.rotation.x += angularSpeed;
    if (this.spindleRunning && this.system === 'turn') this.stock.rotation.x += angularSpeed;
    if (this.spindleRunning && this.system === 'mill') this.tool.rotation.y += angularSpeed;
    for (const door of this.axes?.doors?.children || []) {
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
    this.system = system;
    this.controllerFrame = null;
    this.cuttingActive = false;
    this.cuttingActivity = false;
    this.stock.position.set(0, 0, 0);
    this.stock.rotation.set(0, 0, 0);
    this.camera.clearViewOffset();
    this.doorOpen = false;
    // 切换前先把车刀移出旧刀架，避免旧装配清理时连带销毁仍在复用的刀具组。
    this.scene.add(this.tool);
    this.clear(this.tool);
    this.clear(this.machine);
    this.clear(this.stock);
    this.clear(this.path);
    this.shellMaterials.forEach(material => material.dispose());
    this.shellMaterials = [];
    this.axes = null;
    this.machine.userData = {};
    this.stockMesh = null;
    this.millTopMesh = null;
    this.millWallsMesh = null;
    this.millBottomMesh = null;
    this.millTopGeometry = null;
    this.millSurface = null;
    this.turnProfile = null;
    this.turnToolHolder = null;
    this.currentPoint = null;
    if (system === 'mill') this.buildMill(this.machine);
    else this.buildTurn(this.machine);
    this.axes = this.machine.userData.axes;
    this.shell = this.machine.userData.shell;
    this.machineMode = 'solid';
    this.makeStock(system === 'mill' ? [120, 100, 30] : [80, 160]);
    this.makeTool(1);
    this.setMachineMode(this.machineMode);
    this.fit();
    return true;
  }

  makeStock(dimensions = this.system === 'mill' ? [120, 100, 30] : [80, 160], points = []) {
    this.clear(this.stock);
    this.stock.position.set(0, 0, 0);
    this.stock.rotation.set(0, 0, 0);
    this.stockMesh = null;
    this.millTopMesh = null;
    this.millWallsMesh = null;
    this.millBottomMesh = null;
    this.millTopGeometry = null;
    this.millSurface = null;
    this.stockDimensions = [...dimensions];
    this.cutPoints = null;
    this.cutTool = null;
    this.cutProgress = 0;
    this.cutIndex = 0;
    this.cutT = 0;
    if (this.system === 'mill') {
      const [x, y, z] = dimensions;
      const bounds = cuttingBounds(points, ['x', 'y', 'z']);
      const centerX = bounds ? (bounds.x[0] + bounds.x[1]) / 2 : 0;
      const centerY = bounds ? (bounds.y[0] + bounds.y[1]) / 2 : 0;
      const tableTop = 28;
      const resolution = Math.max(MILL_SURFACE_MIN_CELL_MM, Math.sqrt((x * y) / MILL_SURFACE_MAX_VERTICES));
      const nx = Math.max(1, Math.ceil(x / resolution));
      const ny = Math.max(1, Math.ceil(y / resolution));
      this.workOrigin = new THREE.Vector3(0, tableTop + z * MODEL_SCALE, 0);
      this.stockCenter = new THREE.Vector3(centerX * MODEL_SCALE, tableTop + z * MODEL_SCALE / 2, -centerY * MODEL_SCALE);
      this.stockBounds = {
        x: [centerX - x / 2, centerX + x / 2],
        y: [centerY - y / 2, centerY + y / 2],
        z: [-z, 0],
      };
      this.stockFitsPath = !bounds || (
        bounds.x[1] - bounds.x[0] <= x + 1e-6 &&
        bounds.y[1] - bounds.y[0] <= y + 1e-6 &&
        bounds.z[0] >= -z - 1e-6
      );
      this.millSurface = {
        width: x, length: y, depth: z, nx, ny,
        cellX: x / nx, cellY: y / ny,
        startX: centerX - x / 2, startY: centerY - y / 2,
        values: new Float32Array((nx + 1) * (ny + 1)),
        dirty: null,
        removedVertices: 0,
        maxDepthMm: 0,
      };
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
    const surface = this.millSurface;
    if (!surface) return;
    const { nx, ny, cellX, cellY, startX, startY, values, depth } = surface;
    const index = (i, j) => j * (nx + 1) + i;
    const vertexPosition = (i, j) => [
      (startX + i * cellX) * MODEL_SCALE,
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
      const bottom = new THREE.PlaneGeometry(surface.width * MODEL_SCALE, surface.length * MODEL_SCALE);
      this.millBottomMesh = this.mesh(bottom, this.materials.stock, this.stock, [
        this.stockCenter.x,
        bottomY,
        this.stockCenter.z,
      ], { castShadow: false });
      this.millBottomMesh.rotation.x = Math.PI / 2;
    }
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
        positions.setXYZ(vertex, (startX + i * cellX) * MODEL_SCALE, this.workOrigin.y + values[vertex] * MODEL_SCALE, -(startY + j * cellY) * MODEL_SCALE);
        const dx = (height(i + 1, j) - height(i - 1, j)) / (2 * cellX);
        const dy = (height(i, j + 1) - height(i, j - 1)) / (2 * cellY);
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
    index = [1,2,3].includes(index) ? index : 1;
    this.clear(this.tool);
    this.tool.position.set(0, 0, 0);
    this.tool.rotation.set(0, 0, 0);
    this.tool.scale.set(1,1,1);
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
      const radius = (Math.abs(geometry.radius) || [5,3,6][index - 1]) * MODEL_SCALE;
      const extension = (geometry.physicalLength || 0) * MODEL_SCALE;
      this.tool.userData.mountOffsetY = 334 + extension;
      this.cylinder(this.tool, [0, 38, 0], radius, radius * .88, 76, this.materials.cutter, 48).name = 'mill-cutting-body';
      this.cylinder(this.tool, [0, 130, 0], radius * .9, radius * .9, 108, this.materials.cutter, 40).name = 'mill-tool-shank';
      this.cylinder(this.tool, [0, 190, 0], radius * 1.5, radius * 1.5, 16, this.materials.accent, 40);
      this.cylinder(this.tool, [0, 258, 0], 25, 27, 120, this.materials.dark, 40);
      this.cylinder(this.tool, [0, 326, 0], 39, 39, 16, this.materials.steel, 40);
      if (index === 2) this.mesh(new THREE.SphereGeometry(radius, 32, 20), this.materials.cutter, this.tool, [0, radius, 0]).name = 'mill-ball-tip';
      // 四条螺旋刃线提供旋向与转速的视觉参照，沿刀体轴心旋转。
      for (let flute = 0; flute < 4; flute++) {
        const path = Array.from({ length: 25 }, (_, i) => {
          const angle = flute * Math.PI / 2 + i / 24 * Math.PI * 1.4;
          return new THREE.Vector3(Math.cos(angle) * radius * .96, 2 + i * 3, Math.sin(angle) * radius * .96);
        });
        this.tool.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(path), new THREE.LineBasicMaterial({ color: 0x314149 })));
      }
      this.tool.scale.y = Math.max(.05, (334 + extension) / 334);
    }
  }

  world(point) {
    return this.system === 'mill'
      ? new THREE.Vector3(point[0] * MODEL_SCALE, this.workOrigin.y + point[2] * MODEL_SCALE, -point[1] * MODEL_SCALE)
      : new THREE.Vector3(this.workOrigin.x + point[2] * MODEL_SCALE, this.workOrigin.y, point[0] * MODEL_SCALE / 2);
  }

  setPosition(point) {
    if (!this.workOrigin) return;
    if (!this.currentPoint || point.some((v, i) => v !== this.currentPoint[i])) this.invalidate();
    if (this.system === 'mill') {
      const x = point[0] || 0;
      const y = point[1] || 0;
      const z = point[2] || 0;
      this.axes.table.position.set(-x * MODEL_SCALE, 0, y * MODEL_SCALE);
      this.stock.position.set(-x * MODEL_SCALE, 0, y * MODEL_SCALE);
      this.path.position.set(-x * MODEL_SCALE, 0, y * MODEL_SCALE);
      this.tool.position.set(0, this.workOrigin.y + z * MODEL_SCALE, 0);
      this.axes.spindle.position.y = this.tool.position.y + this.tool.userData.mountOffsetY - this.axes.spindle.userData.noseY;
    } else {
      const x = point[0] || 0;
      const z = point[2] || 0;
      this.axes.turret.position.set(this.workOrigin.x + z * MODEL_SCALE, this.workOrigin.y, x * MODEL_SCALE / 2);
    }
    this.machine.updateMatrixWorld(true);
    const toolTip = this.tool.localToWorld(new THREE.Vector3());
    this.coolantJet.position.copy(toolTip);
    this.workLight.position.copy(toolTip).add(new THREE.Vector3(0, 900, 480));
    this.currentPoint = [...point];
  }

  updateManualCut(from, to, toolIndex = 1, radius = 5) {
    this.cuttingActivity = false;
    if (!from || from.every((value, i) => Math.abs(value - to[i]) < 1e-7)) return;
    const points = [{ p: from }, { p: to, spindle: this.spindleRunning ? this.spindleDirection : 0, toolRadius: radius }];
    const changed = this.system === 'mill'
      ? this.removeMillSegment(points, 1, 0, 1, radius, toolIndex)
      : this.removeTurnSegment(points, 1, 0, 1);
    if (changed) {
      if (this.system === 'mill') this.rebuildMillStock();
      else this.rebuildTurnStock();
      this.cuttingActivity = true;
      this.spawnChips();
    }
  }

  resetMaterialRemoval(points = [], toolIndex = 1) {
    this.cuttingActivity = false;
    this.cuttingActive = false;
    this.cutPoints = points;
    this.cutTool = toolIndex;
    this.cutProgress = 0;
    this.cutIndex = 0;
    this.cutT = 0;
    if (this.system === 'mill' && this.millSurface) {
      this.millSurface.values.fill(0);
      this.millSurface.removedVertices = 0;
      this.millSurface.maxDepthMm = 0;
      this.millSurface.dirty = { minI: 0, minJ: 0, maxI: this.millSurface.nx, maxJ: this.millSurface.ny };
      this.rebuildMillStock();
    } else if (this.system === 'turn' && this.turnProfile) {
      this.turnProfile.fill(this.turnStockRadius);
      this.turnStats = { removedSlices: 0, maxDepthMm: 0 };
      this.turnDirty = { minSample: 0, maxSample: this.turnProfile.length - 1 };
      this.rebuildTurnStock();
    }
  }

  removeMillSegment(points, index, fromT, toT, radius, toolIndex = 1) {
    if (points[index]?.noCut) return false;
    if (points[index].rapid || points[index].spindle === 0 || toT <= fromT) return false;
    radius = points[index].toolRadius ?? radius;
    const surface = this.millSurface;
    const first = points[index - 1].p;
    const second = points[index].p;
    const x0 = first[0] + (second[0] - first[0]) * fromT;
    const y0 = first[1] + (second[1] - first[1]) * fromT;
    const z0 = first[2] + (second[2] - first[2]) * fromT;
    const x1 = first[0] + (second[0] - first[0]) * toT;
    const y1 = first[1] + (second[1] - first[1]) * toT;
    const z1 = first[2] + (second[2] - first[2]) * toT;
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
      for (let i = minI; i <= maxI; i++) {
        const x = surface.startX + i * surface.cellX;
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
          if (toolIndex === 2) {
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
        const tipOffset = toolIndex === 2
          ? radius - Math.sqrt(Math.max(0, radius ** 2 - distanceSquared))
          : 0;
        const cutZ = Math.max(-surface.depth, Math.min(0, z0 + (z1 - z0) * t + tipOffset));
        const offset = j * (surface.nx + 1) + i;
        if (cutZ < surface.values[offset] - 1e-5) {
          if (surface.values[offset] >= -1e-4 && cutZ < -1e-4) surface.removedVertices++;
          surface.values[offset] = cutZ;
          surface.maxDepthMm = Math.max(surface.maxDepthMm, -cutZ);
          this.markMillDirty(i, j);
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

  updateMaterialRemoval(points, progress, toolIndex = 1) {
    this.cuttingActivity = false;
    if (this.cutPoints !== points || this.cutTool !== toolIndex || progress < this.cutProgress - 1e-7) {
      this.resetMaterialRemoval(points, toolIndex);
    }
    this.cutProgress = progress;
    if (points.length < 2) return this.inspectMaterialRemoval();

    const indexAtProgress = THREE.MathUtils.clamp(progress, 0, 1) * (points.length - 1);
    const completed = Math.floor(indexAtProgress);
    const fraction = indexAtProgress - completed;
    const radius = [5, 3, 6][toolIndex - 1] || 5;
    let changed = false;
    if (completed > this.cutIndex) {
      if (this.cutIndex > 0 && this.cutT < 1) {
        changed = this.system === 'mill'
          ? this.removeMillSegment(points, this.cutIndex + 1, this.cutT, 1, radius, toolIndex) || changed
          : this.removeTurnSegment(points, this.cutIndex + 1, this.cutT, 1) || changed;
      }
      const firstComplete = this.cutT > 0 ? this.cutIndex + 2 : this.cutIndex + 1;
      for (let index = firstComplete; index <= completed; index++) {
        changed = this.system === 'mill'
          ? this.removeMillSegment(points, index, 0, 1, radius, toolIndex) || changed
          : this.removeTurnSegment(points, index, 0, 1) || changed;
      }
      this.cutIndex = completed;
      this.cutT = 0;
    }
    if (fraction > this.cutT && completed < points.length - 1) {
      changed = this.system === 'mill'
        ? this.removeMillSegment(points, completed + 1, this.cutT, fraction, radius, toolIndex) || changed
        : this.removeTurnSegment(points, completed + 1, this.cutT, fraction) || changed;
      this.cutT = fraction;
    }
    if (changed) {
      if (this.system === 'mill') this.rebuildMillStock();
      else this.rebuildTurnStock();
      this.cuttingActivity = true;
      this.spawnChips();
    }
    return this.inspectMaterialRemoval();
  }

  inspectMaterialRemoval() {
    if (this.system === 'mill' && this.millSurface) {
      return {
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
    return { stockFitsPath: this.stockFitsPath, removedVertices: 0, maxDepthMm: 0, cutProgress: 0 };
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
    if (this.system !== 'mill') return null;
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
    this.stock.traverse(object => { if (object.isMesh) stockParts.push(object); });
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
    const stockBounds = box(this.stock);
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
    };
  }

  setPath(points) {
    this.clear(this.path);
    this.resetMaterialRemoval(points, this.cutTool || 1);
    if (!this.workOrigin || !points.length) return;
    const selected = points.filter((_point, index) => index % Math.max(1, Math.floor(points.length / 12000)) === 0);
    const geometry = new THREE.BufferGeometry().setFromPoints(selected.map(item => this.world(item.p)));
    this.path.add(new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0xb74347, opacity: .86, transparent: true })));
  }

  fit(view = 'iso') {
    if (this.controllerFrame) this.releaseControllerView();
    this.view = view;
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
    this.camera.position.copy(tip).add(direction.multiplyScalar(this.system === 'turn' ? 1150 : 930));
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
