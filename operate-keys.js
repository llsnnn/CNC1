// 840D sl 的 OP 导航键与 MCP 机床键分区，键位采用 SinuTrain 的通用布局。
import { escapeHtml } from './program.js';

export function operateKeys() {
  const key = (label, attributes, title) =>
    `<button type="button" ${attributes} title="${escapeHtml(title)}">${escapeHtml(label)}</button>`;
  const nav = [
    ['MACHINE','machine','机床','id="operate-machine"'], ['PROGRAM','program','程序编辑',''],
    ['OFFSET','parameter','参数',''], ['PROGRAM MANAGER','manager','程序管理器',''],
    ['ALARM','alarm','诊断',''], ['MENU SELECT','menu','操作区选择','id="operate-menu-select"']
  ].map(([label, area, title, id]) => key(label, `${id} data-op-area="${area}"`, title)).join('');
  const modes = [['JOG','JOG','连续/增量点动'],['HANDLE','HANDLE','手轮增量进给'],['REF','REF POINT','JOG 下回参考点'],['MDI','MDA','手动数据自动运行'],['AUTO','AUTO','自动运行']]
    .map(([mode,label,title]) => key(label,`data-mode="${mode}" data-operate-mode="${mode}"`,title)).join('');
  const axes = ['X','Y','Z','A','C'].map(axis => key(axis,`data-select-axis="${axis}"`,`选择 ${axis} 轴`)).join('');
  const keyboardRows = [
    ['G','X','Y','Z','A','C','F','S','T','7','8','9'],
    ['M','N','D','H','I','J','K','R','P','4','5','6'],
    ['Q','L','B','E','O','U','V','W','=','1','2','3'],
    ['+','/','(',')','"',';','*',',','SPACE','0','.','-'],
    ['[',']','←','→','↑','↓','HOME','END','BS','DEL','INSERT','INPUT']
  ];
  const keyboard = keyboardRows.flat().map(value => key(value==='SPACE'?'空格':value,
    `data-nc-key="${value==='"'?'&quot;':value}"${value==='INSERT'?' aria-pressed="true"':''}`,
    ({INPUT:'插入换行；不启动 NC',INSERT:'切换插入或覆盖输入',BS:'删除光标前字符',DEL:'删除光标后字符',HOME:'行首',END:'行尾',SPACE:'输入空格'})[value] || `输入或移动 ${value}`)).join('');
  const overrides = [['feed','进给',5],['rapid','快移',25],['spindle','主轴',10]]
    .map(([id,label,step]) => `<div class="operate-dial" data-override-control="${id}"><b>${label}倍率</b><div class="operate-dial-control">
      ${key('−',`data-override-step="${id}" data-step-direction="-1"`,`降低${label}倍率 ${step}%`)}
      <span class="operate-dial-face" aria-hidden="true"><i data-dial-pointer="${id}"></i></span>
      ${key('+',`data-override-step="${id}" data-step-direction="1"`,`提高${label}倍率 ${step}%`)}</div>
      <output data-override-for="${id}" aria-live="polite">100%</output><input type="range" data-override-control="${id}" aria-label="${label}倍率" min="${id==='feed'?0:id==='rapid'?0:50}" max="${id==='feed'?200:id==='rapid'?100:150}" step="${step}" value="100"><small>仿真范围 · ${id==='feed'?'0–200':id==='rapid'?'0–100':'50–150'}% · ${step}% / 格</small></div>`).join('');
  return `<div class="operate-control-deck"><aside class="operate-mcp-rail" aria-label="机床电气与倍率">
    <div class="cnc-console-electrical"><button id="cnc-power" title="机床电源">电源</button><button id="cnc-servo" title="使能伺服">伺服</button>
      <button id="door-toggle" title="舱门">舱门</button><button id="cnc-estop" title="按下或释放急停">急停</button></div>
    <div class="operate-overrides"><b>倍率<small>仿真旋钮</small></b>${overrides}</div></aside>
    <div class="operate-operator-keys"><div class="operate-op"><span>OP</span><div class="operate-op-keys">${nav}</div></div>
    <div class="operate-nc-keyboard" aria-label="NC 字母数字键盘">${keyboard}</div>
    <div class="operate-mcp">
      <div class="operate-key-bank"><b>工作方式</b><div class="operate-mcp-modes">${modes}</div></div>
      <div class="operate-key-bank"><b>轴选择</b><div class="operate-axis-select">${axes}</div>
        <div class="operate-axis-directions">${key('−','data-axis-direction="minus"','所选轴负向')}${key('+','data-axis-direction="plus"','所选轴正向')}</div></div>
      <div class="operate-key-bank operate-cycle-bank"><b>通道控制</b><div class="operate-mcp-actions">
        ${key('RESET','id="cnc-cycle-reset" data-operate-action="reset"','通道复位')}${key('SINGLE BLOCK','id="cnc-single" data-operate-action="single"','单段运行')}
        ${key('CYCLE STOP','id="cnc-cycle-pause" data-operate-action="stop"','暂停程序')}${key('CYCLE START','id="cnc-cycle-start" data-operate-action="start"','启动或继续执行')}</div></div>
      <div class="operate-manual-settings"><div class="operate-jog-settings"><label>JOG 点动方式<select data-jog-increment aria-label="JOG 连续点动或增量"><option value="continuous">连续（按住移动）</option>
          <option value="0.001">增量 0.001</option><option value="0.01">增量 0.01</option><option value="0.1" selected>增量 0.1</option><option value="1">增量 1</option></select></label><small>仿真增量 mm / °</small></div>
      <div class="operate-handwheel"><b>手轮</b><span data-handwheel-axis>X</span>
        ${key('−',`data-handwheel-direction="-1"`,`手轮负向一格`)}<output data-handwheel-step>0.100 mm / °</output>${key('+',`data-handwheel-direction="1"`,`手轮正向一格`)}
        <small>HANDLE 模式 · 每按一次走一个仿真增量</small></div></div>
      <details class="operate-aux"><summary>机床辅助功能</summary><div>
        ${key('主轴','id="cnc-spindle"','启动或停止主轴')}${key('旋向','id="cnc-spindle-direction"','主轴旋转方向')}
        ${key('冷却','id="cnc-coolant"','冷却开关')}${key('工作灯','id="cnc-worklight"','工作灯开关')}
        ${key('M01','id="cnc-optional-stop"','选择停')}${key('/','id="cnc-block-skip"','程序跳段')}
      </div></details>
    </div><div class="operate-console-accessories" aria-label="声音与音量"></div></div></div>`;
}
