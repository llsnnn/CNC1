// 日期：2026-11-19；执行者：Codex。屏幕软键随操作区改变，OP 与 MCP 保持在原位。
import { escapeHtml } from './program.js';
import { createOperateData } from './operate-data.js';
import { operateKeys } from './operate-keys.js';
import { operateMachine, operateChannelStatus, operateFunctionText } from './operate-machine.js';

let activePanel;
let removeListeners;
let stopPanelJog;
export function refreshOperate() { activePanel?.(); }
export function stopOperateJog() { stopPanelJog?.(); }

export function operatePowerReason(s, reset = true) {
  if (s.emergencyStop) return '先按“急停”释放急停，再按 RESET 清除状态。';
  if (!s.machinePower) return '先按“电源”接通机床电源。';
  if (reset && s.resetRequired) return '先按 RESET 清除启动或急停状态。';
  return '';
}

export function operateMotionReason(s, scene, requireReference = true) {
  if (s.modelLoading) return '请等待 DMU 75 模型加载完成。';
  if (!s.loaded) return 'DMU 75 模型未就绪；请检查模型文件后重新选择五轴系统。';
  const power = operatePowerReason(s);
  if (power) return power;
  if (!s.servoReady) return '先按“伺服”使能轴伺服。';
  if (!requireReference) return '';
  const axes = [...'XYZAC'].filter((_,i) => !s.referenced[i]);
  if (axes.length) {
    const mode = s.controlMode === 'REF' ? '' : s.controlMode === 'JOG' ? '先按 REF POINT，' : '先按 JOG → REF POINT，';
    return `${mode}逐个选择未回参考点的轴 ${axes.join('、')} 并按“+”（此仿真模型）。`;
  }
  return scene.doorOpen ? '先按舱门开关关闭舱门。' : '';
}

export function operateStartReason(s, scene) {
  if (s.running) return '当前通道正在运行；可以等待结束，或按 CYCLE STOP 暂停。';
  const motion = operateMotionReason(s, scene);
  if (motion) return motion;
  if (!['AUTO','MDI'].includes(s.controlMode)) return '先切换到 AUTO 运行主程序，或切换到 MDA 输入程序段。';
  if (s.controlMode === 'MDI' && !s.mdiReturn && !s.mdiBuffer.trim()) return 'MDA 输入为空：先打开 MACHINE 页面，在 MDA 程序框输入 NC 程序段。';
  if (s.controlMode === 'AUTO' && !s.text.trim()) return '当前没有主程序：先到程序管理器选择一个 NC 主程序并按“执行”。';
  return '';
}

export function mountOperate(api) {
  removeListeners?.();
  const { state:s, scene } = api;
  const data = createOperateData(api);
  let area = 'machine', axis = 'X', selected = s.name, machine = true, subview = '', lastPage = '', held = null, jogIncrement = '0.1', attempted = '';
  let inputTarget = null, insertMode = true;
  const names = { machine:'机床', parameter:'参数', program:'程序', manager:'程序管理器', alarm:'诊断' };
  const busy = () => !!data.channelReason();
  api.openDrawer('SINUMERIK 840D sl · CNC 操作面板', `<div class="cnc-console sinumerik-console operate-console">
    <div class="cnc-console-head"><span class="cnc-model-name"><b class="cnc-brand-name">SIEMENS</b><small>SINUMERIK OPERATE · 840D sl</small></span></div>
    <div class="operate-panel" id="cnc-screen-content"><div class="operate-status"><i class="operate-led"></i><b data-status></b><span data-path></span><strong>通道 1</strong></div>
    <p class="operate-guidance" id="operate-guidance" data-operate-guidance role="status" aria-live="polite" aria-atomic="true"></p>
    <p class="operate-guidance" data-controller-message role="status" hidden></p>
    <div class="operate-screen"><aside class="operate-machine-rail" aria-label="机床状态"><b>机床<br>状态</b><div><span>电源</span><strong data-operate-rail-power>OFF</strong></div><div><span>伺服</span><strong data-operate-rail-servo>OFF</strong></div><div><span>参考轴</span><strong data-operate-rail-reference>0/5</strong></div><div><span>主轴</span><strong data-operate-rail-spindle>STOP</strong></div><div><span>舱门</span><strong data-operate-rail-door>关</strong></div><small>状态模拟</small></aside><div class="operate-screen-main"></div><div class="operate-vsk"></div></div><div class="operate-hsk"></div>
    ${operateKeys()}</div></div>`, 'cnc');
  const root = document.querySelector('.operate-console'), $ = q => root.querySelector(q);
  const all = q => [...root.querySelectorAll(q)];
  const content = $('.operate-screen-main'), hbar = $('.operate-hsk'), vbar = $('.operate-vsk');
  const guidance = $('[data-operate-guidance]');
  function inputKey(key) {
    const target = inputTarget?.isConnected ? inputTarget : $('#cnc-mdi-input, #operate-editor-text');
    const navigation = ['←','→','↑','↓','HOME','END'].includes(key);
    if (!target || target.disabled || (!navigation && target.readOnly)) { api.toast('先打开 MDA 或程序编辑页面，通道停止后再输入。'); return; }
    inputTarget = target;
    if (key === 'INSERT') {
      insertMode = !insertMode;
      $('[data-nc-key=INSERT]').setAttribute('aria-pressed',insertMode);
    } else {
      const text = target.value;
      let start = target.selectionStart, end = target.selectionEnd;
      const lineStart = start > 0 ? text.lastIndexOf('\n',start-1)+1 : 0;
      const nextNewline = text.indexOf('\n',start), lineEnd = nextNewline < 0 ? text.length : nextNewline;
      if (navigation) {
        let position = key === '←' ? (start === end ? Math.max(0,start-1) : start)
          : key === '→' ? (start === end ? Math.min(text.length,end+1) : end)
          : key === 'HOME' ? lineStart : lineEnd;
        if (key === '↑') { const previous = text.lastIndexOf('\n',lineStart-2)+1; position = lineStart > 0 ? Math.min(lineStart-1,previous+start-lineStart) : 0; }
        if (key === '↓') { const following = text.indexOf('\n',lineEnd+1); position = lineEnd < text.length ? Math.min(following < 0 ? text.length : following,lineEnd+1+start-lineStart) : text.length; }
        target.setSelectionRange(position,position);
      } else {
        const value = key === 'INPUT' ? '\n' : key === 'SPACE' ? ' ' : key === 'BS' || key === 'DEL' ? '' : key;
        if (start === end) {
          if (key === 'BS') start = Math.max(0,start-1);
          else if (key === 'DEL') end = Math.min(text.length,end+1);
          else if (!insertMode && key !== 'INPUT') end = Math.min(lineEnd,end+value.length);
        }
        target.setRangeText(value,start,end,'end');
        target.dispatchEvent(new Event('input',{bubbles:true}));
      }
    }
    target.focus({preventScroll:true});
  }
  const move = () => operateMotionReason(s,scene,false);
  const manual = () => ['REF','JOG'].includes(s.controlMode);
  const stopFirst = '程序正在运行：先按 CYCLE STOP 暂停。';
  const selectManual = '先按 JOG；回参考点时再按 REF POINT。';
  function axisReason(direction) {
    if (!manual()) return selectManual;
    if (s.running) return stopFirst;
    if (s.controlMode === 'JOG' && s.speed === 0) return '进给倍率为 0%；调高倍率后再执行 JOG 点动。';
    const hardware = move();
    if (hardware) return hardware;
    if (s.controlMode === 'REF' && direction === 'minus') return '回参考点时，请选择待回参考的轴并按“+”（此仿真模型）。';
    if (s.controlMode === 'REF' && s.referenceReturn && !s.referenceAxes.includes('XYZAC'.indexOf(axis))) return data.channelReason();
    if (s.controlMode === 'REF' && s.machineLock) return '先解除机床锁定，再执行回参考点。';
    return '';
  }
  function handwheelReason() {
    if (s.controlMode !== 'HANDLE') return '先选择 HANDLE 手轮方式。';
    if (s.running) return stopFirst;
    if (s.speed === 0) return '进给倍率为 0%；调高进给倍率后再手轮移动。';
    return move();
  }
  const overrideKey = {feed:'speed',rapid:'rapidOverride',spindle:'spindleOverride'};
  const overrideLimits = {feed:[0,200],rapid:[0,100],spindle:[50,150]};
  const overrideSteps = {feed:5,rapid:25,spindle:10};
  function setOverride(id, value) {
    const [min,max] = overrideLimits[id] || [0,100];
    s[overrideKey[id]] = Math.max(min,Math.min(max,value));
    const slider=$(`[data-override-control="${id}"][type="range"]`);
    if(slider)slider.value=String(s[overrideKey[id]]);
    if(id==='feed' || id==='rapid'){
      const external=document.querySelector(id==='feed'?'#feed-override':'#rapid-override');
      if(external) external.value=String(s[overrideKey[id]]);
      const readout=document.querySelector(id==='feed'?'#feed-override-value':'#rapid-override-value');
      if(readout)readout.textContent=`${s[overrideKey[id]]}%`;
    }
    if(id==='feed'){
      const range=document.querySelector('#speed');
      const readout=document.querySelector('#speed-value');
      if(range)range.value=String(s.speed);
      if(readout)readout.textContent=String(s.speed);
    }
    if (id === 'spindle') scene.setSpindleSpeed((s.commandRpm || s.modal.rpm) * s.spindleOverride / 100);
    refresh();
  }
  const reasonFor = {
    start:() => s.preparing ? '主程序正在准备，可按 CYCLE STOP 取消。' : operateStartReason(s,scene),
    stop:() => s.running || s.preparing ? '' : '当前通道已停止；程序运行时可按 CYCLE STOP 暂停。',
    servo:() => operatePowerReason(s),
    plus:() => s.controlMode === 'HANDLE' ? handwheelReason() : axisReason('plus'),
    minus:() => s.controlMode === 'HANDLE' ? handwheelReason() : axisReason('minus'),
    axisPlus:() => axisReason('plus'),
    axisMinus:() => axisReason('minus'),
    selectAxis:() => s.running ? stopFirst : manual() || s.controlMode === 'HANDLE' ? '' : selectManual,
    mdaClear:() => data.channelReason() || (!s.mdiBuffer.trim() ? '没有可删除的程序段；先在 MDA 程序框输入内容。' : ''),
    mdaEdit:() => s.running || s.mdiReturn ? data.channelReason() : '',
    edit:() => api.listOperatePrograms().some(item => item.name === selected) ? '' : '先在 NC 主程序列表中选择要打开的文件。',
    execute:() => data.channelReason() || (api.listOperatePrograms().some(item => item.name === selected) ? '' : '先在 NC 主程序列表中选择要执行的文件。'),
    save:() => data.saveReason(),
    parameter:() => data.channelReason(),
    measure:() => data.channelReason() || operateMotionReason(s,scene) || (!Number.isFinite($('#touch-known')?.valueAsNumber) ? '请先填写接触点的已知坐标，再按“测量写入”。' : ''),
    spindle:() => operatePowerReason(s,false) || (!s.servoReady ? '先按“伺服”使能轴伺服。' : '') || (!s.spindleOn && scene.doorOpen ? '先关闭舱门，再启动主轴。' : ''),
    direction:() => s.spindleOn ? '先按“主轴”停止旋转，再切换旋向。' : '',
    coolant:() => operatePowerReason(s,false),
    single:() => s.running ? stopFirst : '',
    skip:() => data.channelReason(),
  };
  for (const mode of ['JOG','HANDLE','REF','AUTO','MDI']) reasonFor[mode] = () => s.running ? stopFirst : mode !== s.controlMode && !s.referenceReturn ? data.channelReason() : '';

  function baseGuidance() {
    const recovery = s.alarm && s.operateRecovery?.alarm === s.alarm ? s.operateRecovery.next : '';
    if (area === 'program') return data.editorView()?.locked ? data.channelReason() : '';
    if (area === 'parameter') return data.channelReason();
    if (area === 'manager') return reasonFor.execute();
    if (area === 'alarm') return recovery || move();
    if (area !== 'machine') return '';
    const hardware = move();
    if (hardware) return hardware;
    if (s.running) return '';
    if (s.preparing) return '正在准备主程序，可按 CYCLE STOP 取消。';
    if (s.referenceReturn) return data.channelReason();
    if (s.controlMode === 'REF') return [...'XYZAC'].some((_,i) => !s.referenced[i])
      ? operateMotionReason(s,scene) : '各轴已回参考点；如需运行程序，请选择 AUTO 或 MDA。';
    if (s.controlMode === 'JOG' || s.controlMode === 'HANDLE') return '';
    return reasonFor.start() || data.channelReason() || recovery;
  }
  function updateGuidance(key = attempted) {
    attempted = key;
    const reason = reasonFor[key]?.();
    if (!reason) attempted = '';
    const message = reason || baseGuidance();
    if (guidance.textContent !== message) guidance.textContent = message;
    guidance.hidden = !message;
  }
  function refreshGuidance() {
    const controls = {
      '#cnc-cycle-start':'start', '#cnc-cycle-pause':'stop', '#cnc-servo':'servo',
      '#cnc-single':'single', '#cnc-spindle':'spindle', '#cnc-spindle-direction':'direction', '#cnc-coolant':'coolant', '#cnc-block-skip':'skip',
      '[data-select-axis]':'selectAxis', '[data-axis-direction=plus]':'axisPlus', '[data-axis-direction=minus]':'axisMinus',
      '[data-handwheel-direction="1"]':'plus', '[data-handwheel-direction="-1"]':'minus',
      '[data-operate-action=mdaClear]':'mdaClear', '#cnc-mdi-input':'mdaEdit', '[data-operate-action=edit]':'edit', '[data-operate-action=execute]':'execute',
      '#operate-editor-save, [data-operate-action=save]':'save', '#operate-editor-text, [data-work-offset], [data-tool-field]':'parameter',
      '#touch-form input, #touch-form select':'parameter', '#touch-form button':'measure',
    };
    for (const mode of ['JOG','HANDLE','REF','AUTO','MDI']) controls[`[data-mode=${mode}]`] = mode;
    for (const [selector,key] of Object.entries(controls)) all(selector).forEach(button => {
      if (button.id === 'operate-editor-text' && !data.editorView()?.active) return;
      const reason = reasonFor[key]();
      button.dataset.operateHelp = key;
      button.dataset.baseTitle ??= button.title;
      button.title = reason || button.dataset.baseTitle;
      if (button.tagName === 'BUTTON' && reason) button.setAttribute('aria-disabled','true');
      else button.removeAttribute('aria-disabled');
      if (reason) button.setAttribute('aria-describedby','operate-guidance');
      else button.removeAttribute('aria-describedby');
    });
    updateGuidance();
  }
  const areaKey = a => ({label:names[a],area:a,run:() => go(a)});
  function go(a) {
    if (a === 'program' && area !== 'program') data.openEditor(selected || s.name);
    area = a; attempted = ''; redraw();
  }
  function edit() { if (data.openEditor(selected)) { area = 'program'; redraw(); } }
  function execute() {
    const item = api.listOperatePrograms().find(p => p.name === selected);
    if (item && api.applyFile(item.name,item.text,{keepPanel:true})) {
      area = 'machine'; subview = ''; api.setCncMode('AUTO'); redraw();
    }
  }
  function setPage(page) { s.offsetPage = page; go('parameter'); }
  function clearMda() { if (!busy()) { s.mdiBuffer = ''; redraw(); $('#cnc-mdi-input')?.focus(); } }
  function setSubview(view) { subview = subview === view ? '' : view; redraw(); }
  function keys() {
    const key = (label,run,extra={}) => ({label,run,...extra});
    if (area === 'menu') return [[...Object.keys(names).map(areaKey)],[]];
    if (area === 'manager') return [[key('NC',() => redraw())],[
      key('打开',edit,{action:'edit'}), key('执行',execute,{action:'execute'})]];
    if (area === 'parameter') return [[key('刀具表',() => setPage('tool')),null,key('零点偏移',() => setPage('work'))],[]];
    if (area === 'program') return [[areaKey('manager')],[key('保存',() => $('#operate-editor-save')?.click(),{action:'save'})]];
    if (area === 'alarm') return [[areaKey('machine')],[]];
    const horizontal = [null,null,null,null,key('位置',() => { subview=''; redraw(); })];
    if (s.controlMode === 'MDI') horizontal[0] = key('删除程序段',clearMda,{action:'mdaClear'});
    return [horizontal,[key('G 功能',() => setSubview('g')),key('辅助功能',() => setSubview('m')),null,null,null,null,
      key(machine ? '实际值 机床' : '实际值 工件',() => { machine=!machine; redraw(); })]];
  }
  const buttons = (items,attr) => Array.from({length:8},(_,i) => {
    const item = items[i];
    return `<button type="button" data-${attr}="${i+1}" ${!item || item.disabled ? 'disabled' : ''}${item?.area ? ' data-operate-area="'+item.area+'"' : ''}${item?.action ? ' data-operate-action="'+item.action+'"' : ''}>${escapeHtml(item?.label || '')}</button>`;
  }).join('');
  function html() {
    if (area === 'machine') return operateMachine(api,axis,{machine,subview});
    if (area === 'program') return data.renderEditor();
    if (area === 'parameter') return data.renderParameters();
    if (area === 'manager') return `<section><div class="operate-title-row"><b>程序管理器</b><span>NC / 主程序</span></div><div class="operate-dir-head">名称<span>类型</span></div><div class="operate-program-list">${api.listOperatePrograms().map(p =>
      `<button data-program-name="${escapeHtml(p.name)}" class="${p.name===selected?'active':''}"><span>${escapeHtml(p.name)}</span><small>主程序</small></button>`).join('')}</div></section>`;
    if (area === 'alarm') return `<section><div class="operate-title-row"><b>诊断</b><span>通道 1</span></div><p class="operate-area-info">${escapeHtml(s.alarm || '没有活动报警')}</p></section>`;
    return '<section><div class="operate-title-row"><b>MENU SELECT</b><span>操作区选择</span></div><p class="operate-area-info">用屏幕下方的软键选择操作区。</p></section>';
  }
  function redraw() { lastPage=''; refresh(); }
  function updateMachineReadout() {
    if (area !== 'machine') return;
    const xyz = machine ? api.currentMachinePosition() : api.currentWorkPosition();
    const rotary = api.currentRotaryPosition();
    for (const [index,axis] of [...'XYZAC'].entries()) {
      const value = index < 3 ? xyz[index] : rotary[axis] || 0;
      const output = $(`[data-position-value="${axis}"]`);
      if (output) output.textContent = Number(value || 0).toFixed(3);
    }
    const block = s.executedBlock >= 0 && !s.manual && !s.referenceReturn
      ? (s.blocks[s.executedBlock]?.id === s.executedBlock ? s.blocks[s.executedBlock] : s.blocks.find(item => item.id === s.executedBlock)) : null;
    const code = block?.code || api.programLines(s.controlMode === 'MDI' ? s.mdiBuffer : s.text).find(line => /^\s*(?:N\d+\s+)?[GMSTXYZAC][\s\d="]/i.test(line)) || '—';
    const actualFeed = Number(block?.feed ?? s.modal.feed) || 0;
    const rpm = s.spindleOn ? (s.commandRpm || s.modal.rpm) * s.spindleOverride / 100 : 0;
    const update = (selector,value) => { const node = $(selector); if (node) node.textContent = String(value); };
    update('[data-actual-block]',code);
    update('[data-live-tool]',`T${Number(scene.mountedTool || s.modal.tool) || 1} D${Number(s.modal.d) || 0}`);
    update('[data-feed-programmed]',actualFeed.toLocaleString('en-US',{useGrouping:false,maximumFractionDigits:1}));
    update('[data-feed-effective]',(actualFeed*s.speed/100).toLocaleString('en-US',{useGrouping:false,maximumFractionDigits:1}));
    update('[data-feed-override]',s.speed);
    update('[data-spindle-override]',s.spindleOverride);
    update('[data-live-rpm]',rpm.toLocaleString('en-US',{useGrouping:false,maximumFractionDigits:1}));
    const channel=operateChannelStatus(s), functions=operateFunctionText(s);
    const led=$('.operate-state-led');
    if (led) { led.classList.toggle('active',s.running); led.classList.toggle('alarm',!!s.alarm||s.emergencyStop); }
    update('.operate-run-state strong',channel.label);
    update('[data-live-g-functions]',functions.g);
    update('[data-live-m-functions]',functions.m);
    update('[data-live-coordinate-system]',`${machine ? 'MCS 机床' : 'WCS 工件'} · G${s.modal.workSystem}`);
    const stopReason=$('[data-live-stop-reason]');
    if(stopReason){ stopReason.textContent=channel.reason; stopReason.hidden=!channel.reason; }
    const runState=content.querySelector('.operate-run-state');
    if(runState){
      const values=runState.querySelectorAll('b');
      if(values[0])values[0].textContent=s.single?'开':'关';
      if(values[1])values[1].textContent=`${s.speed}%`;
    }
    const label=content.querySelector('[data-live-block-label]');
    if(label) label.textContent=s.executionPrepared?`执行进度 ${(s.progress*100).toFixed(1)}% · 第 ${block?.line!=null?block.line+1:0} 行`:'当前程序段';
    const status=s.alarm||(!s.machinePower?'机床电源关闭':s.resetRequired?'等待复位':!s.servoReady?'伺服未就绪':s.referenceReturn&&s.running?'回参考点':s.running?'循环运行':s.preparing?'准备中':busy()?'进给保持':!s.referenced.every(Boolean)?'等待回参考点':'就绪');
    update('[data-status]',status);
    $('.operate-led')?.classList.toggle('running',s.running);
    $('.operate-led')?.classList.toggle('alarm',!!s.alarm||s.emergencyStop);
    update('[data-operate-rail-power]',s.machinePower?'ON':'OFF');
    update('[data-operate-rail-servo]',s.servoReady?'READY':'OFF');
    update('[data-operate-rail-reference]',`${s.referenced.filter(Boolean).length}/5`);
    update('[data-operate-rail-spindle]',s.spindleOn?`${Math.round((s.commandRpm||s.modal.rpm)*s.spindleOverride/100)} rpm`:'STOP');
    update('[data-operate-rail-door]',scene.doorOpen?'开':'关');
  }
  function refresh() {
    if (!root.isConnected || !document.querySelector('#drawer').open) return;
    const path = s.controlMode === 'MDI' && area==='machine' ? 'MDA' : s.name;
    const status = s.alarm || (!s.machinePower ? '机床电源关闭' : s.resetRequired ? '等待复位' : !s.servoReady ? '伺服未就绪' : s.referenceReturn && s.running ? '回参考点' : s.running ? '循环运行' : s.preparing ? '准备中' : busy() ? '进给保持' : !s.referenced.every(Boolean) ? '等待回参考点' : '就绪');
    $('[data-status]').textContent = status;
    $('[data-path]').textContent = 'NC / ' + path;
    const message = $('[data-controller-message]');
    message.textContent = s.controllerMessage || '';
    message.hidden = !s.controllerMessage;
    $('.operate-led').classList.toggle('running',s.running);
    $('.operate-led').classList.toggle('alarm',!!s.alarm || s.emergencyStop);
    root.dataset.operateAreaCurrent = area;
    for (const [id,enabled] of [['cnc-power',s.machinePower],['cnc-servo',s.servoReady],['cnc-estop',s.emergencyStop],['door-toggle',scene.doorOpen],['cnc-single',s.single],['cnc-sound',s.soundEnabled]]) $('#'+id)?.setAttribute('aria-pressed',Boolean(enabled));
    if ($('#cnc-sound span')) $('#cnc-sound span').textContent = s.soundEnabled ? '声音 ON' : '声音 OFF';
    for (const [id,on] of [['spindle',s.spindleOn],['spindle-direction',s.spindleDirection<0],['coolant',s.coolantOn],['worklight',s.workLightOn],['optional-stop',s.optionalStop],['block-skip',s.blockSkip]]) $('#cnc-'+id).setAttribute('aria-pressed',Boolean(on));
    all('[data-mode]').forEach(b => b.setAttribute('aria-pressed',b.dataset.mode===s.controlMode || (b.dataset.mode==='JOG' && s.controlMode==='REF')));
    all('[data-select-axis]').forEach(b => b.setAttribute('aria-pressed',b.dataset.selectAxis===axis));
    for (const [name,value] of [['feed',s.speed],['spindle',s.spindleOverride],['rapid',s.rapidOverride]]) {
      const output = $('[data-override-for='+name+']');
      if (output) output.value=value+'%';
      const slider = $(`[data-override-control="${name}"][type="range"]`);
      if (slider) slider.value=String(value);
      const pointer = $('[data-dial-pointer='+name+']');
      if (pointer) {
        const [min,max] = overrideLimits[name];
        pointer.style.setProperty('--dial-angle',`${-135 + (value-min)/(max-min)*270}deg`);
      }
    }
    const handwheelScale = jogIncrement === 'continuous' ? .1 : Number(jogIncrement) || .1;
    $('[data-handwheel-axis]')?.replaceChildren(document.createTextNode(axis));
    $('[data-handwheel-step]')?.replaceChildren(document.createTextNode(`${handwheelScale.toFixed(3)} ${axis==='A'||axis==='C'?'°':'mm'}`));
    $('[data-live-feed-override]')?.replaceChildren(document.createTextNode(`${s.speed}%`));
    $('[data-operate-rail-power]')?.replaceChildren(document.createTextNode(s.machinePower?'ON':'OFF'));
    $('[data-operate-rail-servo]')?.replaceChildren(document.createTextNode(s.servoReady?'READY':'OFF'));
    $('[data-operate-rail-reference]')?.replaceChildren(document.createTextNode(`${s.referenced.filter(Boolean).length}/5`));
    $('[data-operate-rail-spindle]')?.replaceChildren(document.createTextNode(s.spindleOn?`${Math.round((s.commandRpm||s.modal.rpm)*s.spindleOverride/100)} rpm`:'STOP'));
    $('[data-operate-rail-door]')?.replaceChildren(document.createTextNode(scene.doorOpen?'开':'关'));
    const machineOrigin = area === 'parameter' ? s.controllerData.machineOrigin : null;
    const sig = JSON.stringify([area,s.name,s.controlMode,!!busy(),s.running,s.selectedTool,s.selectedWork,s.offsetPage,selected,machine,axis,subview,s.alarm,machineOrigin]);
    // 运行时只刷新机床画面。MDA 编辑框保留光标、焦点和未提交的输入。
    if (lastPage===sig) { updateMachineReadout(); refreshGuidance(); return; }
    if (lastPage!==sig) {
      const [h,v] = keys(); hbar.innerHTML = buttons(h,'hsk'); vbar.innerHTML=buttons(v,'vsk');
    }
    const markup = html();
    if (lastPage!==sig || markup!==content._html) {
      const scroll=content.scrollTop; content.innerHTML=markup; content._html=markup; content.scrollTop=scroll;
      data.bind(content,redraw); api.icons();
    }
    lastPage=sig;
    updateMachineReadout();
    refreshGuidance();
  }
  root.addEventListener('input',e => {
    if (e.target.id==='cnc-mdi-input') s.mdiBuffer=e.target.value;
    if (e.target.dataset.overrideControl) setOverride(e.target.dataset.overrideControl,Number(e.target.value));
    if (['cnc-mdi-input','operate-editor-text','touch-known'].includes(e.target.id)) refreshGuidance();
  });
  root.addEventListener('change',e => { if (e.target.hasAttribute('data-jog-increment')) { release(); jogIncrement=e.target.value; refresh(); } });
  root.addEventListener('click',e => {
    const b=e.target.closest('button'); if (!b || b.disabled) return;
    if (b.hasAttribute('data-nc-key')) inputKey(b.dataset.ncKey);
    else if (b.dataset.opArea) { if (b.dataset.opArea==='program') selected=s.name; go(b.dataset.opArea); }
    else if (b.hasAttribute('data-hsk') || b.hasAttribute('data-vsk')) {
      const [h,v]=keys(); (b.dataset.hsk ? h[+b.dataset.hsk-1] : v[+b.dataset.vsk-1])?.run();
    } else if (b.dataset.mode) { api.setCncMode(b.dataset.mode); area='machine'; subview=''; redraw(); }
    else if (b.dataset.selectAxis) { release(); axis=b.dataset.selectAxis; redraw(); }
    else if (b.dataset.programName) { selected=b.dataset.programName; redraw(); }
    else if (b.dataset.axisDirection && !axisReason(b.dataset.axisDirection)) {
      if(s.controlMode==='REF' && b.dataset.axisDirection==='plus') api.executeReferenceReturn('XYZAC'.indexOf(axis));
      else if(s.controlMode==='JOG' && jogIncrement !== 'continuous' && !didHold) api.jog(axis,(b.dataset.axisDirection==='plus'?1:-1)*Number(jogIncrement));
      didHold=false; refresh();
    } else if (b.dataset.handwheelDirection && !handwheelReason()) {
      const step = jogIncrement === 'continuous' ? .1 : Number(jogIncrement) || .1;
      api.jog(axis,Number(b.dataset.handwheelDirection)*step);
      refresh();
    } else if (b.dataset.overrideStep) {
      setOverride(b.dataset.overrideStep,s[overrideKey[b.dataset.overrideStep]] + Number(b.dataset.stepDirection)*overrideSteps[b.dataset.overrideStep]);
    }
  });
  // 捕获阶段保留按键焦点和反馈，在执行器的点击监听器之前拦截不可用动作。
  root.addEventListener('click',e => {
    const control = e.target.closest('[data-operate-help]');
    const key = control?.dataset.operateHelp;
    if (reasonFor[key]?.()) { e.preventDefault(); e.stopImmediatePropagation(); updateGuidance(key); }
  },true);
  root.addEventListener('focusin',e => {
    if (e.target.matches('#cnc-mdi-input, #operate-editor-text')) inputTarget=e.target;
    const key = e.target.dataset.operateHelp;
    if (reasonFor[key]?.()) updateGuidance(key);
  });
  root.addEventListener('dblclick',e => { if (e.target.closest('[data-program-name]')) edit(); });
  let didHold=false;
  function release() { if (held) { clearInterval(held); held=null; api.setJogHeld(false); } }
  stopPanelJog=release;
  root.addEventListener('pointerdown',e => {
    // 屏幕键盘不夺走输入框焦点，沿用原来的光标和选区。
    if (e.target.closest('[data-nc-key]')) { e.preventDefault(); return; }
    const b=e.target.closest('[data-axis-direction]');
    if (!b || axisReason(b.dataset.axisDirection) || s.controlMode!=='JOG' || jogIncrement!=='continuous') return;
    release(); didHold=false;
    b.setPointerCapture(e.pointerId); api.setJogHeld(true);
    const heldAxis=axis;
    const start=performance.now(); let last=start;
    held=setInterval(() => {
      if (!root.isConnected || !document.querySelector('#drawer').open || axisReason(b.dataset.axisDirection) || s.controlMode!=='JOG' || jogIncrement!=='continuous' || axis!==heldAxis) return release();
      const now=performance.now(); if(now-start<80) { last=now; return; }
      didHold=true;
      const rate = axis==='A'||axis==='C' ? 10 : 20;
      const distance=(b.dataset.axisDirection==='plus'?1:-1)*rate*s.speed/100*Math.min(.15,(now-last)/1000); last=now;
      if (!api.jog(axis,distance)) release();
    },40);
  });
  ['pointerup','pointercancel','lostpointercapture'].forEach(type => root.addEventListener(type,release));
  const keydown = e => {
    if (!root.isConnected || !document.querySelector('#drawer').open || e.altKey || e.metaKey || e.ctrlKey) return;
    const fn=/^F([1-8])$/.exec(e.key);
    if (!fn && e.key!=='F10') return;
    e.preventDefault();
    if (e.key==='F10') go(e.shiftKey?'machine':'menu');
    else $(`[data-${e.shiftKey?'vsk':'hsk'}="${fn[1]}"]`)?.click();
  };
  document.addEventListener('keydown',keydown);
  window.addEventListener('blur',release);
  removeListeners=() => {release(); document.removeEventListener('keydown',keydown);window.removeEventListener('blur',release);};
  activePanel=refresh;
  api.bindMachineControls(); api.bindConsoleAccessories(); refresh();
}

