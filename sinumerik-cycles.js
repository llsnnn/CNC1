// 将已核对的钻削循环参数转换成工件坐标系内的实际动作。
const EPSILON = 1e-9;
const MAX_PECKS = 10000;

const require = (condition, message) => {
  if (!condition) throw new Error(message);
};

function drillingPlanes(args, unitScale) {
  const [rtp, rfp, sdis = 0, dp, dpr] = args;
  require(Number.isFinite(rtp) && Number.isFinite(rfp), '循环必须填写返回平面 RTP 和参考平面 RFP');
  require(rtp >= rfp, '本机床的钻孔轴向下进给，返回平面 RTP 不能低于参考平面 RFP');
  require(sdis >= 0, '参考平面安全距离 SDIS 不能为负');
  const relativeDepth = Math.abs(dpr ?? 0);
  const bottom = relativeDepth ? rfp - relativeDepth : dp;
  if (relativeDepth && dp !== undefined && dp !== 0) {
    require(Math.abs(dp - bottom) < EPSILON, '绝对孔底 DP 与相对孔深 DPR 不一致');
  }
  require(Number.isFinite(bottom) && bottom < rfp, '循环必须给出低于参考平面的孔底 DP 或非零孔深 DPR');
  const planes = {
    returnZ: rtp * unitScale,
    referenceZ: rfp * unitScale,
    clearanceZ: (rfp + sdis) * unitScale,
    bottomZ: bottom * unitScale,
  };
  require(Object.values(planes).every(Number.isFinite), '循环长度换算超出范围');
  return planes;
}

function dwellAt(steps, z, value, rpm) {
  if (!value) return;
  // 负值按主轴圈数停留，换算为当前转速对应的秒数。
  const dwell = value > 0 ? value : -value * 60 / rpm;
  require(Number.isFinite(dwell) && dwell > 0, '循环停留时间无效，请检查停留参数和转速');
  steps.push({ z, rapid: false, dwell, noCut: true });
}

function peckDrill(steps, args, planes, { feed, rpm, unitScale }) {
  const [, , , , , firstAbsolute, firstRelative, degression = 0, bottomDwell = 0,
    evacuationDwell = 0, firstFeedFactor = 1, variant = 0, axis = 0,
    minimumPeck = 0, reliefDistance = 0, finalDwell = 0, approachDistance = 0] = args;
  require([0, 1].includes(variant), 'CYCLE83 支持 VARI=0 断屑和 VARI=1 全退排屑');
  require([0, 3].includes(axis), 'CYCLE83 当前使用 G17 钻削轴，_AXN 仅接受 0 或 3');
  require(firstFeedFactor >= .001 && firstFeedFactor <= 1, 'CYCLE83 首啄进给倍率 FRF 必须在 0.001–1');
  require(degression >= -1 && minimumPeck >= 0 && reliefDistance >= -1 && approachDistance >= 0,
    'CYCLE83 的啄深递减、最小啄深或退让距离超出支持范围');
  require(variant === 1 || (!evacuationDwell && !approachDistance), 'CYCLE83 的排屑停留和重进距离要求 VARI=1');
  require(variant === 0 || !reliefDistance, 'CYCLE83 的断屑退让量要求 VARI=0');
  require(degression < 0 || !minimumPeck, 'CYCLE83 显式最小啄深适用于按比例递减');

  const { referenceZ, bottomZ, clearanceZ } = planes;
  const relativePeck = Math.abs(firstRelative ?? 0);
  if (relativePeck && firstAbsolute !== undefined && firstAbsolute !== 0) {
    require(Math.abs(firstAbsolute - (referenceZ / unitScale - relativePeck)) < EPSILON,
      'CYCLE83 首啄的绝对深度 FDEP 与相对深度 FDPR 不一致');
  }
  const firstPeck = relativePeck ? relativePeck * unitScale : referenceZ - (firstAbsolute ?? 0) * unitScale;
  require((relativePeck || firstAbsolute !== undefined) && Number.isFinite(firstPeck) && firstPeck > EPSILON,
    'CYCLE83 必须给出低于参考平面的第一啄 FDEP 或 FDPR');
  const ratio = degression < 0 && degression > -1 ? -degression : 1;
  const minimum = minimumPeck > 0 ? minimumPeck * unitScale : ratio < 1 ? 0 : firstPeck;
  require(minimum <= firstPeck, 'CYCLE83 最小啄深不能大于第一啄');
  require(ratio === 1 || minimum > 0 || referenceZ - bottomZ < firstPeck / (1 - ratio),
    'CYCLE83 当前递减比例无法达到孔底，请设置大于零的最小啄深');
  const decrement = Math.max(0, degression * unitScale);
  let target = Math.max(bottomZ, referenceZ - firstPeck);
  let peck = firstPeck;

  for (let count = 0; count < MAX_PECKS; count++) {
    steps.push({ z: target, rapid: false, feed: count ? feed : feed * firstFeedFactor });
    const remaining = target - bottomZ;
    if (remaining <= EPSILON) {
      dwellAt(steps, target, finalDwell || bottomDwell, rpm);
      return;
    }
    const retreat = reliefDistance === -1 ? 1 : reliefDistance * unitScale;
    const dwell = bottomDwell || (variant === 0 && !retreat ? -1 : 0);
    dwellAt(steps, target, dwell, rpm);
    if (variant === 1) {
      steps.push({ z: clearanceZ, rapid: true });
      dwellAt(steps, clearanceZ, evacuationDwell, rpm);
      const drilled = referenceZ - target;
      const approach = approachDistance ? approachDistance * unitScale : drilled <= 30 ? .6 : Math.min(7, drilled / 50);
      const reentry = Math.min(clearanceZ, target + approach);
      if (reentry < clearanceZ) steps.push({ z: reentry, rapid: true });
    } else if (retreat) {
      steps.push({ z: Math.min(clearanceZ, target + retreat), rapid: true });
    }

    // 尾段小于最小啄深时分配给相邻两啄，避免留下过短的一次进刀。
    if (decrement) {
      peck = Math.max(decrement, peck - decrement);
      if (remaining <= peck) peck = remaining;
      else if (remaining - peck < decrement) {
        peck = remaining > 2 * decrement ? remaining - decrement : remaining > decrement ? remaining / 2 : remaining;
      }
    } else {
      peck = Math.max(minimum, peck * ratio);
      if (remaining > peck && remaining - peck < minimum) peck = remaining / 2;
    }
    require(peck > EPSILON, 'CYCLE83 下一啄的深度过小，请核对递减参数');
    target = Math.max(bottomZ, target - peck);
  }
  throw new Error('CYCLE83 啄钻步数超过 10000，请检查孔深和啄深设置');
}

function tap(steps, args, planes, { feed, rpm, unitScale }) {
  const [, , , , , bottomDwell = 0, finishM = 5, threadSize = 0, pitch, angle,
    tapRpm, reverseRpm = 0, axis = 0, pitchMode = 0, technology = 0, variant = 0, peck = 0, retract = 0] = args;
  require([0, 3].includes(axis), 'CYCLE84 当前使用 G17 钻削轴，_AXN 仅接受 0 或 3');
  require([3, 4, 5].includes(finishM), 'CYCLE84 完成后的主轴动作 SDAC 必须是 M3、M4 或 M5');
  require(!threadSize && [0, 1, 2, 3, 4].includes(pitchMode), 'CYCLE84 请用 PIT 明确给出导程，螺纹表尚未配置');
  require(Number.isFinite(pitch) && pitch !== 0, 'CYCLE84 需要非零导程 PIT');
  require(angle === undefined || angle === 0, 'CYCLE84 的非零起始主轴定向 POSS 需要主轴定向模型');
  require(bottomDwell >= 0 && tapRpm > 0 && reverseRpm >= 0, 'CYCLE84 需要正的攻丝转速 SST 和有效的停留、回退转速');
  require(!technology && [0, 1, 2].includes(variant), 'CYCLE84 支持一刀、断屑和全退排屑三种方式，扩展工艺设置须单独配置');
  require(variant ? peck > 0 : !peck && !retract, 'CYCLE84 分步攻丝需要正的最大进刀深度');
  require(retract >= 0 && (variant === 1 || !retract), 'CYCLE84 局部退让量只适用于断屑方式');
  // 导程单位由 _PITA 选择，与孔位置的编程单位独立。
  const pitchMm = [pitch, pitch, 25.4 / pitch, 25.4 * pitch, Math.PI * pitch][pitchMode];
  const cuttingDirection = Math.sign(pitchMm);
  const lead = Math.abs(pitchMm);
  const outRpm = reverseRpm || tapRpm;
  require(lead > 0 && Number.isFinite(lead * tapRpm) && Number.isFinite(lead * outRpm), 'CYCLE84 导程与转速换算超出范围');
  const moveSynchronized = (z, advancing) => {
    const speed = advancing ? tapRpm : outRpm;
    steps.push({ z, rapid: false, feed: lead * speed, spindle: advancing ? cuttingDirection : -cuttingDirection,
      rpm: speed, noCut: true, synchronizedSpindle: true });
  };
  const stopAndDwell = z => {
    if (bottomDwell) steps.push({ z, rapid: false, spindle: 0, dwell: bottomDwell, noCut: true });
  };
  // 同步进退刀和主轴方向独立于程序 F。螺纹齿形不参与当前体积模型。
  let target = planes.bottomZ;
  if (variant) {
    const stepDepth = peck * unitScale;
    const totalDepth = planes.referenceZ - planes.bottomZ;
    require(Number.isFinite(stepDepth) && totalDepth / stepDepth <= MAX_PECKS, 'CYCLE84 进刀步数超过 10000 或啄深超出范围');
    target = Math.max(planes.bottomZ, planes.referenceZ - stepDepth);
    const relief = retract ? retract * unitScale : 1;
    let count = 0;
    while (target > planes.bottomZ + EPSILON) {
      require(count++ < MAX_PECKS, 'CYCLE84 进刀步数超过 10000，请检查孔深和啄深设置');
      moveSynchronized(target, true);
      stopAndDwell(target);
      const back = variant === 2 ? planes.clearanceZ : Math.min(planes.clearanceZ, target + relief);
      moveSynchronized(back, false);
      if (variant === 2) stopAndDwell(back);
      const remaining = target - planes.bottomZ;
      const advance = remaining >= 2 * stepDepth ? stepDepth : remaining > stepDepth ? remaining / 2 : remaining;
      target = Math.max(planes.bottomZ, target - advance);
    }
  }
  moveSynchronized(planes.bottomZ, true);
  stopAndDwell(planes.bottomZ);
  moveSynchronized(planes.clearanceZ, false);
  steps.push({ z: planes.returnZ, rapid: true, feed, spindle: finishM === 3 ? 1 : finishM === 4 ? -1 : 0, rpm, noCut: true });
}

export function resolveDrillCycle(name, args, { unitScale = 1, feed, rpm, spindle, startZ } = {}) {
  const cycle = String(name).toUpperCase();
  const limits = { CYCLE82: [6, 15], CYCLE83: [17, 21], CYCLE84: [18, 25] };
  require(Object.hasOwn(limits, cycle), `未实现钻削循环 ${cycle}`);
  const [implemented, maximum] = limits[cycle];
  require(Array.isArray(args) && args.length <= maximum && Array.from(args).every(value => value === undefined || Number.isFinite(value)),
    `${cycle} 参数必须为有限数值，可省略可选参数`);
  const option = args.findIndex((value, index) => index >= implemented && value !== undefined && value !== 0);
  require(option < 0, `${cycle} 第 ${option + 1} 个参数需要尚未配置的循环选项`);
  require(Number.isFinite(unitScale) && unitScale > 0 && Number.isFinite(startZ),
    `${cycle} 需要有效的长度单位和当前钻削轴位置`);
  require(Number.isFinite(feed) && feed > 0 && Number.isFinite(rpm) && rpm >= 0, `${cycle} 需要有效的进给和主轴设定`);
  if (cycle !== 'CYCLE84') {
    require(rpm > 0 && (spindle === 1 || spindle === -1), `${cycle} 钻孔前请先设置主轴转速和方向`);
  }

  const planes = drillingPlanes(args, unitScale);
  const steps = [];
  if (Math.abs(startZ - planes.clearanceZ) > EPSILON) steps.push({ z: planes.clearanceZ, rapid: true });
  if (cycle === 'CYCLE84') {
    tap(steps, args, planes, { feed, rpm, unitScale });
    return steps;
  }
  if (cycle === 'CYCLE82') {
    steps.push({ z: planes.bottomZ, rapid: false, feed });
    dwellAt(steps, planes.bottomZ, args[5], rpm);
  } else {
    peckDrill(steps, args, planes, { feed, rpm, unitScale });
  }
  steps.push({ z: planes.returnZ, rapid: true, feed });
  return steps;
}
