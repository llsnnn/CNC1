// 日期：2026-11-19；执行者：Codex。Operate 程序编辑器与参数区。
import { escapeHtml } from './program.js';

export function createOperateData(api) {
  const drafts = new Map();
  let editorName = '';

  // 通道停止待续时保留插补状态；此时也不重建当前程序或写入参数。
  const channelReason = () => {
    const { running, preparing, mdiReturn, executionPrepared, progress, referenceReturn, referenceAxes, controlMode } = api.state;
    if (running) return '通道正在运行；先等当前动作结束，或按 CYCLE STOP 暂停后按 RESET 结束。';
    if (preparing) return '主程序正在准备，按 CYCLE STOP 可取消。';
    if (referenceReturn) {
      const axes = referenceAxes.map(i => 'XYZAC'[i]).join('、');
      const mode = controlMode === 'REF' ? '' : '回到 REF POINT，';
      return `回参考点已暂停；${mode}选回 ${axes} 轴并按“+”继续，或按 RESET 结束。`;
    }
    if (mdiReturn || (executionPrepared && progress < 1)) return '通道已暂停；按 CYCLE START 继续执行至完成，或按 RESET 结束后重试。';
    return '';
  };
  const program = name => api.listOperatePrograms().find(item => item.name === name);

  function openEditor(name = api.state.name) {
    if (!program(name)) return false;
    editorName = name;
    return true;
  }

  function editorView() {
    const name = editorName || api.state.name;
    const item = program(name);
    if (!item) return null;
    const active = name === api.state.name;
    const draft = drafts.get(name);
    return { name, text: draft ?? item.text, active, dirty: draft !== undefined && draft !== item.text, locked: active && !!channelReason() };
  }

  function saveReason() {
    const view = editorView();
    if (!view) return '先到程序管理器选中并打开一个主程序。';
    if (view.locked) return channelReason();
    return view.dirty ? '' : '程序没有改动；编辑程序后再按“保存”。';
  }

  function saveEditor() {
    const view = editorView();
    if (!view?.dirty || view.locked) return false;
    if (view.active) {
      if (!api.applyFile(view.name, view.text, { keepPanel: true })) return false;
    } else {
      api.rememberOperateProgram(view.name, view.text);
      api.toast(`已保存 ${view.name}`);
    }
    drafts.delete(view.name);
    return true;
  }

  function renderEditor() {
    const view = editorView();
    if (!view) return '<section class="operate-program-view"><div class="operate-title-row"><b>程序编辑</b></div><p class="operate-empty">没有打开的主程序</p></section>';
    const mode = view.active ? '通道当前程序' : '目录程序';
    const status = view.locked ? '只读 · 通道占用' : view.dirty ? '未保存' : '已保存';
    return `<section class="operate-program-view operate-editor">
      <div class="operate-title-row"><b>${escapeHtml(view.name)}</b><span>${mode} · MPF</span></div>
      <textarea id="operate-editor-text" class="editor" aria-label="MPF 程序编辑" rows="10" spellcheck="false" autocomplete="off" ${view.locked ? 'readonly' : ''}>\n${escapeHtml(view.text)}</textarea>
      <div class="operate-manager-actions"><span data-operate-edit-status role="status">${status}</span>
        <button id="operate-editor-save" type="button"><i data-lucide="save"></i>保存</button>
      </div>
    </section>`;
  }

  function renderParameters() {
    return `<section class="operate-data-view" data-operate-parameters>
      <div class="operate-title-row"><b>参数</b><span>${channelReason() ? '只读 · 通道占用' : '刀具 / 零点偏移'}</span></div>
      ${api.offsetScreen()}
    </section>`;
  }

  function bind(root, render) {
    const editor = root.querySelector('#operate-editor-text');
    const save = root.querySelector('#operate-editor-save');
    if (editor && save) {
      editor.oninput = () => {
        const view = editorView();
        if (!view || view.locked) return;
        const original = program(view.name).text;
        const text = original.includes('\r\n') ? editor.value.replace(/\n/g, '\r\n') : editor.value;
        if (text === original) drafts.delete(view.name);
        else drafts.set(view.name, text);
        root.querySelector('[data-operate-edit-status]').textContent = text === original ? '已保存' : '未保存';
      };
      save.onclick = () => { if (saveEditor()) render(); };
    }
    const parameters = root.querySelector('[data-operate-parameters]');
    if (!parameters) return;
    api.bindOffsetInputs();
    parameters.querySelectorAll('[data-work-offset], [data-tool-field], #touch-form input, #touch-form select, #touch-form button').forEach(input => {
      const locked = !!channelReason();
      if (input.tagName === 'INPUT') { input.disabled = false; input.readOnly = locked; }
      if (input.tagName === 'SELECT') input.disabled = locked;
      const change = input.onchange;
      if (change) input.onchange = event => { if (!channelReason()) change(event); };
    });
    const form = parameters.querySelector('#touch-form');
    const submit = form?.onsubmit;
    if (submit) form.onsubmit = event => {
      if (channelReason()) event.preventDefault();
      else submit(event);
    };
  }

  return { openEditor, editorView, saveEditor, saveReason, channelReason, renderEditor, renderParameters, bind };
}
