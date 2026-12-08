import { escapeHtml } from './program.js';

// 一个通道的实际值、刀具、进给、主轴及当前段随执行器刷新。只读 NC 状态。
export function operateMachine(api, selectedAxis, {machine = true, subview = ''} = {}) {
  const {state:s,scene} = api, modal = s.modal;
  const rotary = api.currentRotaryPosition();
  const origin = s.controllerData.workOffsets[modal.workSystem] || [0,0,0];
  const compensation = api.activeCompensation();
  const xyz = api.currentMachinePosition().map((value,i) => machine ? value : value - origin[i] - compensation[i]);
  const coord = machine ? 'MCS 机床' : 'WCS 工件';
  const rows = ['X','Y','Z','A','C'].map((axis,i) => {
    const num = i < 3 ? xyz[i] : rotary[axis] || 0;
    const flag = s.controlMode === 'REF' ? (s.referenced[i] ? '✓' : '○') : '';
    return `<div class="${axis === selectedAxis ? 'axis-current' : ''}"><strong>${axis}</strong><output data-position-value="${axis}">${num.toFixed(3)}</output><small>${i < 3 ? 'mm' : '°'} ${flag}</small></div>`;
  }).join('');
  const mda = s.controlMode === 'MDI';
  const actual = s.executedBlock >= 0 && !s.manual && !s.referenceReturn ? s.blocks.find(b => b.id === s.executedBlock) : null;
  const code = actual?.code || (mda ? s.mdiBuffer : s.text).split(/\r?\n/).find(line => /^\s*(?:N\d+\s+)?[GMSTXYZAC][\s\d="]/i.test(line)) || '—';
  const mode = {MDI:'MDA',REF:'JOG · REF POINT'}[s.controlMode] || s.controlMode;
  const format = n => Number(n || 0).toLocaleString('en-US',{useGrouping:false,maximumFractionDigits:1});
  const rpm = s.spindleOn ? (s.commandRpm || modal.rpm) * s.spindleOverride / 100 : 0;
  let details = '';
  if (subview === 'g') details = `<div class="operate-detail"><b>有效 G 功能</b>G${modal.motion}　G${modal.absolute ? 90 : 91}　G${modal.plane}　G${modal.workSystem}</div>`;
  if (subview === 'm') details = `<div class="operate-detail"><b>辅助功能</b>${s.spindleOn ? (s.spindleDirection < 0 ? 'M4' : 'M3') : 'M5'}　${s.coolantOn ? 'M8' : 'M9'}</div>`;
  return `<section class="operate-machine-view">
    <div class="operate-title-row"><b>机床</b><span>通道 1　·　${mode}</span></div>
    <div class="operate-machine-columns">
      <div><h3>${coord}　实际位置</h3><div class="operate-values">${rows}</div></div>
      <div class="operate-tfs"><h3>T, F, S</h3>
        <div><b>T</b><strong>T${Number(scene.mountedTool || modal.tool) || 1}</strong><small>主轴刀具</small></div>
        <div><b>F</b><strong>${format(modal.feed)}</strong><small>设定 mm/min　${s.speed}%</small></div>
        <div><b>S1</b><strong>${format(rpm)}</strong><small>实际 r/min　${s.spindleOverride}%</small></div>
      </div>
    </div>${details}
    <div class="operate-block"><small>当前程序段</small><code data-actual-block>${escapeHtml(code)}</code></div>
    ${mda ? `<label class="operate-mda-line">MDA 程序<textarea id="cnc-mdi-input" aria-label="MDA 程序" spellcheck="false" ${s.running || s.mdiReturn ? 'readonly' : ''}>${escapeHtml(s.mdiBuffer)}</textarea></label>` : ''}
    </section>`;
}
