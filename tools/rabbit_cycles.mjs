// 只展开当前演示文件中的循环组合，不接受未核对的参数模式。
const CALL = /^MCALL\s+CYCLE(82|83|84)\s*\(([^()]*)\)$/i;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const TOLERANCE = 1e-9;

function validate(condition, message) {
  if (!condition) throw new Error(message);
}

function clearanceAndDepth(args) {
  const [returnPlane, reference, safety, depth, relativeDepth] = args;
  const clearance = reference + safety;
  validate(safety >= 0 && depth < reference && returnPlane >= reference && relativeDepth === 0,
    '仅支持绝对深度的向下钻孔和位于工件表面之上的返回平面');
  return { returnPlane, reference, clearance, depth };
}

function appendDwell(steps, seconds) {
  if (seconds > 0) steps.push({ dwell: seconds });
}

export function expandRabbitCycle(code, pose, feed, rpm) {
  const match = CALL.exec(code.trim());
  validate(match, `不支持的钻孔循环：${code}`);
  const cycle = Number(match[1]);
  const args = match[2].split(',').map(value => {
    value = value.trim();
    validate(!value || NUMBER.test(value) && Number.isFinite(Number(value)), `循环参数必须是有限数值：${value}`);
    return Number(value);
  });
  validate(args.length === (cycle === 82 ? 6 : 14), `CYCLE${cycle} 的参数数量未核对`);
  validate(pose && ['X', 'Y', 'Z', 'A', 'C'].every(key => Number.isFinite(pose[key]))
    && Math.abs(pose.A) < TOLERANCE && Math.abs(pose.C % 360) < TOLERANCE,
    '该演示钻孔循环只在转台垂直时展开');
  validate(Number.isFinite(feed) && feed > 0 && Number.isFinite(rpm) && rpm > 0, '展开钻孔前必须设定正的进给与主轴转速');
  const { returnPlane, reference, clearance, depth } = clearanceAndDepth(args);
  // 横向定位由调用者处理；这里仅产生当前孔轴方向上的动作。
  const steps = [{ motion: 0, Z: clearance }];
  if (cycle === 82) {
    const dwell = args[5];
    validate(dwell >= 0, '该点钻循环只支持按秒停留');
    steps.push({ motion: 1, Z: depth, feed });
    appendDwell(steps, dwell);
  } else if (cycle === 83) {
    const [, , , , , firstAbsolute, peck, reduction, dwell, evacuationDwell, firstFeedScale, variant, axis, minimum] = args;
    const totalDepth = reference - depth;
    validate(firstAbsolute === 0 && peck > 0 && totalDepth / peck < 10000 && reduction === 0
      && dwell >= 0 && evacuationDwell >= 0 && firstFeedScale > 0 && firstFeedScale <= 1
      && variant === 1 && axis === 0 && minimum === 0, '仅支持恒啄深及全退排屑的钻孔循环');
    let peckDepth = Math.min(peck, totalDepth);
    let feedScale = firstFeedScale;
    for (;;) {
      const target = Math.max(depth, reference - peckDepth);
      steps.push({ motion: 1, Z: target, feed: feed * feedScale });
      appendDwell(steps, dwell);
      const remaining = target - depth;
      if (remaining <= TOLERANCE) break;
      const approachGap = peckDepth <= 30 ? 0.6 : Math.min(7, peckDepth / 50);
      steps.push({ motion: 0, Z: clearance });
      appendDwell(steps, evacuationDwell);
      steps.push({ motion: 0, Z: target + approachGap });
      // 若末孔不足两轮且多于一轮，平分剩余深度，避免最后一次极短进刀。
      peckDepth += remaining >= 2 * peck ? peck : remaining > peck ? remaining / 2 : remaining;
      feedScale = 1;
    }
  } else {
    const [, , , , , dwell, exitSpindle, threadSize, pitch, orientation, tapRpm, reverseRpm, axis, pitchMode] = args;
    validate(dwell >= 0 && exitSpindle === 3 && threadSize === 0 && pitch > 0 && orientation === 0
      && tapRpm > 0 && reverseRpm >= 0 && axis === 0 && pitchMode === 0, '仅支持以正螺距定义的向下刚性攻丝');
    const outRpm = reverseRpm || tapRpm;
    // 攻丝的轴向速度由导程与主轴转速决定，原块的 F 值留待循环退出后恢复。
    steps.push({ motion: 1, Z: depth, feed: pitch * tapRpm, spindle: 1, rpm: tapRpm });
    if (dwell > 0) {
      steps.push({ motion: 0, Z: depth, spindle: 0 });
      appendDwell(steps, dwell);
    }
    steps.push({ motion: 1, Z: clearance, feed: pitch * outRpm, spindle: -1, rpm: outRpm });
    steps.push({ motion: 0, Z: returnPlane, feed, spindle: 1, rpm });
    return steps;
  }
  steps.push({ motion: 0, Z: returnPlane, feed });
  return steps;
}
