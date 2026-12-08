// 日期：2026-11-19；执行者：Codex。屏幕软键随操作区改变，OP 与 MCP 保持在原位。
import { escapeHtml } from './program.js';
import { createOperateData } from './operate-data.js';
import { operateKeys } from './operate-keys.js';
import { operateMachine } from './operate-machine.js';

let activePanel;
let removeListeners;
export function refreshOperate() { activePanel?.(); }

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
  let area = 'machine', axis = 'X', selected = s.name, machine = true, subview = '', lastPage = '', held = null, jogIncrement = '', attempted = '';
  const names = { machine:'机床', parameter:'参数', program:'程序', manager:'程序管理器', alarm:'诊断' };
  const busy = () => !!data.channelReason();
  api.openDrawer('SINUMERIK 840D sl · CNC 操作面板', `<div class="cnc-console sinumerik-console operate-console">
    <div class="cnc-console-head"><span class="cnc-model-name"><b class="cnc-brand-name">SIEMENS</b><small>SINUMERIK OPERATE · 840D sl</small></span>
    <div class="cnc-console-electrical"><button id="cnc-power" title="机床电源">电源</button><button id="cnc-servo" title="使能伺服">伺服</button>
    <button id="door-toggle" title="舱门"><span>舱门</span></button><button id="cnc-estop" title="按下或释放急停">急停</button></div></div>
    <div class="operate-panel" id="cnc-screen-content"><div class="operate-status"><i class="operate-led"></i><b data-status></b><span data-path></span><strong>通道 1</strong></div>
    <p class="operate-guidance" id="operate-guidance" data-operate-guidance role="status" aria-live="polite" aria-atomic="true"></p>
    <div class="operate-screen"><div class="operate-screen-main"></div><div class="operate-vsk"></div></div><div class="operate-hsk"></div>
    ${operateKeys()}</div></div>`, 'cnc');
  const root = document.querySelector('.operate-console'), $ = q => root.querySelector(q);
  const all = q => [...root.querySelectorAll(q)];
  const content = $('.operate-screen-main'), hbar = $('.operate-hsk'), vbar = $('.operate-vsk');
  const guidance = $('[data-operate-guidance]');
  const move = () => operateMotionReason(s,scene,false);
  const manual = () => ['REF','JOG'].includes(s.controlMode);
  const stopFirst = '程序正在运行：先按 CYCLE STOP 暂停。';
  const selectManual = '先按 JOG；回参考点时再按 REF POINT。';
  function axisReason(direction) {
    if (!manual()) return selectManual;
    if (s.running) return stopFirst;
    const hardware = move();
    if (hardware) return hardware;
    if (s.controlMode === 'REF' && direction === 'minus') return '回参考点时，请选择待回参考的轴并按“+”（此仿真模型）。';
    if (s.controlMode === 'REF' && s.referenceReturn && !s.referenceAxes.includes('XYZAC'.indexOf(axis))) return data.channelReason();
    if (s.controlMode === 'REF' && s.machineLock) return '先解除机床锁定，再执行回参考点。';
    return '';
  }
  const reasonFor = {
    start:() => operateStartReason(s,scene),
    stop:() => s.running ? '' : '当前通道已停止；程序运行时可按 CYCLE STOP 暂停。',
    servo:() => operatePowerReason(s),
    plus:() => axisReason('plus'),
    minus:() => axisReason('minus'),
    selectAxis:() => s.running ? stopFirst : manual() ? '' : selectManual,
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
  for (const mode of ['JOG','REF','AUTO','MDI']) reasonFor[mode] = () => s.running ? stopFirst : mode !== s.controlMode && !s.referenceReturn ? data.channelReason() : '';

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
    if (s.referenceReturn) return data.channelReason();
    if (s.controlMode === 'REF') return [...'XYZAC'].some((_,i) => !s.referenced[i])
      ? operateMotionReason(s,scene) : '各轴已回参考点；如需运行程序，请选择 AUTO 或 MDA。';
    if (s.controlMode === 'JOG') return '';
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
      '[data-select-axis]':'selectAxis', '[data-axis-direction=plus]':'plus', '[data-axis-direction=minus]':'minus',
      '[data-operate-action=mdaClear]':'mdaClear', '#cnc-mdi-input':'mdaEdit', '[data-operate-action=edit]':'edit', '[data-operate-action=execute]':'execute',
      '#operate-editor-save, [data-operate-action=save]':'save', '#operate-editor-text, [data-work-offset], [data-tool-field]':'parameter',
      '#touch-form input, #touch-form select':'parameter', '#touch-form button':'measure',
    };
    for (const mode of ['JOG','REF','AUTO','MDI']) controls[`[data-mode=${mode}]`] = mode;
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
  function refresh() {
    if (!root.isConnected || !document.querySelector('#drawer').open) return;
    const path = s.controlMode === 'MDI' && area==='machine' ? 'MDA' : s.name;
    const status = s.alarm || (!s.machinePower ? '机床电源关闭' : s.resetRequired ? '等待复位' : !s.servoReady ? '伺服未就绪' : s.referenceReturn && s.running ? '回参考点' : s.running ? '运行' : busy() ? '程序中断' : !s.referenced.every(Boolean) ? '等待回参考点' : '就绪');
    $('[data-status]').textContent = status;
    $('[data-path]').textContent = 'NC / ' + path;
    $('.operate-led').classList.toggle('running',s.running);
    root.dataset.operateAreaCurrent = area;
    for (const [id,enabled] of [['cnc-power',s.machinePower],['cnc-servo',s.servoReady],['cnc-estop',s.emergencyStop],['door-toggle',scene.doorOpen],['cnc-single',s.single],['cnc-sound',s.soundEnabled]]) $('#'+id)?.setAttribute('aria-pressed',Boolean(enabled));
    if ($('#cnc-sound span')) $('#cnc-sound span').textContent = s.soundEnabled ? '声音 ON' : '声音 OFF';
    for (const [id,on] of [['spindle',s.spindleOn],['spindle-direction',s.spindleDirection<0],['coolant',s.coolantOn],['worklight',s.workLightOn],['optional-stop',s.optionalStop],['block-skip',s.blockSkip]]) $('#cnc-'+id).setAttribute('aria-pressed',Boolean(on));
    all('[data-mode]').forEach(b => b.setAttribute('aria-pressed',b.dataset.mode===s.controlMode || (b.dataset.mode==='JOG' && s.controlMode==='REF')));
    all('[data-select-axis]').forEach(b => b.setAttribute('aria-pressed',b.dataset.selectAxis===axis));
    for (const [name,value] of [['feed',s.speed],['spindle',s.spindleOverride],['rapid',s.rapidOverride]]) {
      $('#'+name+'-override').value = value; $('[data-override-for='+name+']').value=value+'%';
    }
    const sig = JSON.stringify([area,s.name,s.controlMode,!!busy(),s.running,s.selectedTool,s.selectedWork,s.offsetPage,selected,machine,axis,subview,s.alarm]);
    // 运行时只刷新机床画面。MDA 编辑框保留光标、焦点和未提交的输入。
    if (lastPage===sig && (area !== 'machine' || s.controlMode==='MDI' && !busy())) { refreshGuidance(); return; }
    if (lastPage!==sig) {
      const [h,v] = keys(); hbar.innerHTML = buttons(h,'hsk'); vbar.innerHTML=buttons(v,'vsk');
    }
    const markup = html();
    if (lastPage!==sig || markup!==content._html) {
      const scroll=content.scrollTop; content.innerHTML=markup; content._html=markup; content.scrollTop=scroll;
      data.bind(content,redraw); api.icons();
    }
    lastPage=sig;
    refreshGuidance();
  }
  root.addEventListener('input',e => {
    if (e.target.id==='cnc-mdi-input') s.mdiBuffer=e.target.value;
    if (['cnc-mdi-input','operate-editor-text','touch-known'].includes(e.target.id)) refreshGuidance();
  });
  root.addEventListener('change',e => { if (e.target.hasAttribute('data-jog-increment')) { jogIncrement=e.target.value; } });
  root.addEventListener('click',e => {
    const b=e.target.closest('button'); if (!b || b.disabled) return;
    if (b.dataset.opArea) { if (b.dataset.opArea==='program') selected=s.name; go(b.dataset.opArea); }
    else if (b.hasAttribute('data-hsk') || b.hasAttribute('data-vsk')) {
      const [h,v]=keys(); (b.dataset.hsk ? h[+b.dataset.hsk-1] : v[+b.dataset.vsk-1])?.run();
    } else if (b.dataset.mode) { api.setCncMode(b.dataset.mode); area='machine'; subview=''; redraw(); }
    else if (b.dataset.selectAxis) { axis=b.dataset.selectAxis; redraw(); }
    else if (b.dataset.programName) { selected=b.dataset.programName; redraw(); }
    else if (b.dataset.axisDirection && !axisReason(b.dataset.axisDirection)) {
      if(s.controlMode==='REF' && b.dataset.axisDirection==='plus') api.executeReferenceReturn('XYZAC'.indexOf(axis));
      else if(s.controlMode==='JOG' && !didHold) api.jog(axis,(b.dataset.axisDirection==='plus'?1:-1)*(Number(jogIncrement) || s.jogStep));
      didHold=false; refresh();
    }
  });
  // 捕获阶段保留按键焦点和反馈，在执行器的点击监听器之前拦截不可用动作。
  root.addEventListener('click',e => {
    const control = e.target.closest('[data-operate-help]');
    const key = control?.dataset.operateHelp;
    if (reasonFor[key]?.()) { e.preventDefault(); e.stopImmediatePropagation(); updateGuidance(key); }
  },true);
  root.addEventListener('focusin',e => {
    const key = e.target.dataset.operateHelp;
    if (reasonFor[key]?.()) updateGuidance(key);
  });
  root.addEventListener('dblclick',e => { if (e.target.closest('[data-program-name]')) edit(); });
  let didHold=false;
  function release() { if (held) { clearInterval(held); held=null; api.setJogHeld(false); } }
  root.addEventListener('pointerdown',e => {
    const b=e.target.closest('[data-axis-direction]');
    if (!b || axisReason(b.dataset.axisDirection) || s.controlMode!=='JOG' || jogIncrement) return;
    release(); didHold=false;
    b.setPointerCapture(e.pointerId); api.setJogHeld(true);
    const start=performance.now(); let last=start;
    held=setInterval(() => {
      if (!root.isConnected || !document.querySelector('#drawer').open || axisReason(b.dataset.axisDirection) || s.controlMode!=='JOG') return release();
      const now=performance.now(); if(now-start<250) { last=now; return; }
      didHold=true; const distance=(b.dataset.axisDirection==='plus'?1:-1)*5*s.speed/100*Math.min(.15,(now-last)/1000); last=now;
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

