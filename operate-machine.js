import { escapeHtml } from './program.js';

// 与执行时钟一致：主轴同步段优先于停留、快移、空运行和进给倍率。
export function operateChannelStatus(s) {
  const next = s.points[Math.min(s.points.length-1,Math.floor(s.progress*Math.max(0,s.points.length-1))+1)];
  const multiplier = next?.synchronizedSpindle ? (s.spindleOn ? s.spindleOverride / 100 : 0) : next?.dwell ? 1
    : next?.rapid ? s.rapidOverride / 100 : s.dryRun ? 10 : s.speed / 100;
  const stopped = s.running && multiplier === 0;
  const reason = stopped ? next?.synchronizedSpindle ? '主轴同步段等待主轴旋转；恢复主轴后继续。'
    : `${next?.rapid ? '快移倍率' : '进给倍率'}为 0%；程序停留在当前插补位置，恢复倍率后继续。` : '';
  const label = s.emergencyStop ? '急停' : s.alarm ? '报警' : s.referenceReturn ? '回参考点' : stopped ? '倍率停留'
    : s.running ? '循环运行' : s.preparing ? '准备中' : s.mdiReturn || (s.executionPrepared && s.progress < 1) ? '进给保持'
    : s.progress >= 1 ? '程序结束' : '就绪';
  return { label, reason: (s.alarm && s.operateRecovery?.alarm === s.alarm ? s.operateRecovery.next : s.alarm) || reason };
}

export function operateFunctionText(s) {
  const modal = s.modal;
  const tolerance = Number(modal.pathRounding?.tolerance || 0).toLocaleString('en-US',{useGrouping:false,maximumFractionDigits:4});
  return {
    g: `G${modal.motion}　G${modal.absolute ? 90 : 91}　G${modal.plane}　G${modal.units === 20 ? 20 : 21}　G${modal.workSystem}　G${modal.cutter}${modal.pathRounding?.mode ? `　${modal.pathRounding.mode} ADIS ${tolerance} mm` : modal.exactStop ? '　G60 精确停止' : ''}${modal.tcp ? '　TRAORI' : ''}${modal.cycleFrame?.active ? '　CYCLE800 倾斜平面' : ''}`,
    m: `${s.spindleOn ? (s.spindleDirection < 0 ? 'M4 主轴反转' : 'M3 主轴正转') : 'M5 主轴停止'}　${s.coolantOn ? 'M8 冷却开' : 'M9 冷却关'}　${s.optionalStop ? 'M01 选择停止开' : 'M01 选择停止关'}　${s.blockSkip ? '跳段开' : '跳段关'}`
  };
}

// 一个通道的实际值、刀具、进给、主轴及当前段随执行器刷新。只读 NC 状态。
export function operateMachine(api, selectedAxis, {machine = true, subview = ''} = {}) {
  const {state:s,scene} = api, modal = s.modal;
  const rotary = api.currentRotaryPosition();
  const xyz = machine ? api.currentMachinePosition() : api.currentWorkPosition();
  const coord = machine ? 'MCS 机床' : 'WCS 工件';
  const rows = ['X','Y','Z','A','C'].map((axis,i) => {
    const num = i < 3 ? xyz[i] : rotary[axis] || 0;
    const flag = s.controlMode === 'REF' ? (s.referenced[i] ? '✓' : '○') : '';
    return `<div class="${axis === selectedAxis ? 'axis-current' : ''}"><strong>${axis}</strong><output data-position-value="${axis}">${num.toFixed(3)}</output><small>${i < 3 ? 'mm' : '°'} ${flag}</small></div>`;
  }).join('');
  const mda = s.controlMode === 'MDI';
  const actual = s.executedBlock >= 0 && !s.manual && !s.referenceReturn
    ? (s.blocks[s.executedBlock]?.id === s.executedBlock ? s.blocks[s.executedBlock] : s.blocks.find(b => b.id === s.executedBlock)) : null;
  const code = actual?.code || api.programLines(mda ? s.mdiBuffer : s.text).find(line => /^\s*(?:N\d+\s+)?[GMSTXYZAC][\s\d="]/i.test(line)) || '—';
  const mode = {MDI:'MDA',REF:'JOG · REF POINT'}[s.controlMode] || s.controlMode;
  const format = n => Number(n || 0).toLocaleString('en-US',{useGrouping:false,maximumFractionDigits:1});
  const rpm = s.spindleOn ? (s.commandRpm || modal.rpm) * s.spindleOverride / 100 : 0;
  const programFeed = Number(actual?.feed ?? modal.feed) || 0;
  const feedUnit = 'mm/min';
  const effectiveFeed = programFeed * s.speed / 100;
  const channel = operateChannelStatus(s), functions = operateFunctionText(s);
  let details = `<div class="operate-run-state"><span><i class="operate-state-led ${s.running ? 'active' : s.alarm ? 'alarm' : ''}"></i>通道状态</span><strong>${channel.label}</strong><span>单段</span><b>${s.single ? '开' : '关'}</b><span>进给倍率</span><b data-live-feed-override>${s.speed}%</b></div><div class="operate-stop-reason" data-live-stop-reason role="status" ${channel.reason ? '' : 'hidden'}>${escapeHtml(channel.reason)}</div>`;
  if (subview === 'g') details = `<div class="operate-detail"><b>有效 G 功能</b><span data-live-g-functions>${escapeHtml(functions.g)}</span><small>当前已解析的仿真模态；直线轴 mm，回转轴 °</small></div>${details}`;
  if (subview === 'm') details = `<div class="operate-detail"><b>辅助功能状态</b><span data-live-m-functions>${escapeHtml(functions.m)}</span></div>${details}`;
  return `<section class="operate-machine-view">
    <div class="operate-title-row"><b>机床</b><span>通道 1　·　${mode}</span></div>
    <div class="operate-machine-columns">
      <div><h3>${coord}　实际位置</h3><div class="operate-values">${rows}</div></div>
      <div class="operate-tfs"><h3>T, F, S</h3>
        <div><b>T</b><strong data-live-tool>T${Number(scene.mountedTool || modal.tool) || 1} D${Number(modal.d) || 0}</strong><small>主轴刀具 · 当前刀沿</small></div>
        <div><b>F</b><strong><span data-feed-programmed>${format(programFeed)}</span> <small>${feedUnit}</small></strong><small>程序进给 · 倍率 <span data-feed-override>${s.speed}</span>%</small><small>倍率后 <span data-feed-effective>${format(effectiveFeed)}</span> ${feedUnit}</small></div>
        <div><b>S1</b><strong data-live-rpm>${format(rpm)}</strong><small>仿真实际 r/min　<span data-spindle-override>${s.spindleOverride}</span>%</small></div>
      </div>
    </div>${details}
    <div class="operate-position-meta"><span data-live-coordinate-system>${coord} · ${s.modal?.workSystem ? `G${s.modal.workSystem}` : '工件坐标'}</span><span>直线轴 mm · 回转轴 °</span></div>
    <div class="operate-block"><small data-live-block-label>${s.executionPrepared ? `执行进度 ${(s.progress*100).toFixed(1)}% · 第 ${actual?.line != null ? actual.line+1 : 0} 行` : '当前程序段'}</small><code data-actual-block>${escapeHtml(code)}</code></div>
    ${mda ? `<label class="operate-mda-line">MDA 程序<textarea id="cnc-mdi-input" aria-label="MDA 程序" spellcheck="false" ${s.running || s.mdiReturn ? 'readonly' : ''}>${escapeHtml(s.mdiBuffer)}</textarea></label>` : ''}
    </section>`;
}
