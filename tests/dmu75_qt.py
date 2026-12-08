"""在桌面宿主中打开五轴系统，检查载入的主轴、网格和操作区。"""
import json
from pathlib import Path
import sys
import time
import tempfile

from PySide6.QtCore import QTimer
from PySide6.QtWidgets import QApplication
from shiboken6 import delete

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import desktop

# 验证使用独立配置目录，不写入用户的桌面工作区。
ROOT = Path(__file__).resolve().parents[1]
desktop.DATA = Path(tempfile.mkdtemp(prefix="operate-qt-", dir=ROOT / ".codex"))
StudioWindow = desktop.StudioWindow

app = QApplication([])
manifest = json.loads((Path(__file__).resolve().parents[1] / 'assets/machines/dmg75/assembly.json').read_text(encoding='utf-8'))
window = StudioWindow(sys.argv[1])
window.show()
page = window.web.page()
end = time.monotonic() + 65


def check():
    page.runJavaScript("""
        (() => {
          if (!window.studio?.state.loaded) return '';
          if (!window.dmuCheckStarted) {
            window.dmuCheckStarted = true;
            const selector = document.querySelector('#system');
            selector.value = 'five-axis';
            selector.dispatchEvent(new Event('change', {bubbles:true}));
            return '';
          }
          if (studio.scene.modelId !== 'dmg75-sinumerik-5x') return '';
          if (!document.querySelector('.sinumerik-console')) {
            document.querySelector('[data-page=cnc]').click();
            return '';
          }
          const panel = document.querySelector('.sinumerik-console');
          if (!window.operateQtStage) {
            panel.querySelector('#operate-menu-select').click();
            window.operateQtStage = 'select-area';
            return '';
          }
          if (window.operateQtStage === 'select-area') {
            panel.querySelector('[data-operate-area=manager]').click();
            window.operateQtStage = 'select-program';
            return '';
          }
          if (window.operateQtStage === 'select-program') {
            panel.querySelector('[data-program-name="DMU75_DEMO.MPF"]').click();
            panel.querySelector('[data-operate-action=execute]').click();
            window.operateQtStage = 'machine';
            return '';
          }
          if (window.operateQtStage === 'machine') {
            panel.querySelector('[data-mode=MDI]').click();
            for (const value of ['G','9','0']) panel.querySelector(`[data-nc-key="${value}"]`).click();
            window.operateQtKeyboard = panel.querySelector('#cnc-mdi-input').value;
            panel.querySelector('[data-mode=AUTO]').click();
            window.operateQtStage = 'verified';
            return '';
          }
          const info = studio.scene.inspectModel();
          return JSON.stringify({controller:studio.state.controllerProfile, faces:info.triangles,
            mountGap:info.mountGap, axes:document.querySelectorAll('[data-position-value]').length,
            area:panel.dataset.operateAreaCurrent, horizontal:panel.querySelectorAll('[data-hsk]').length,
            vertical:panel.querySelectorAll('[data-vsk]').length, selected:studio.state.name, running:studio.state.running,
            keyboard:panel.querySelectorAll('[data-nc-key]').length,
            typed:window.operateQtKeyboard, dials:panel.querySelectorAll('.operate-mcp-rail .operate-dial').length,
            mode:studio.state.controlMode,
            webGL:!studio.scene.renderer.getContext().isContextLost()});
        })()
    """, received)


def received(raw):
    if raw:
        values = json.loads(raw)
        print(json.dumps(values), flush=True)
        passed = (values['controller'] == 'sinumerik-840dsl' and values['faces'] == manifest['geometry']['triangleCount']
                  and values['axes'] == 5 and values['webGL'] and values['mountGap'] < 0.001
                  and (values['horizontal'], values['vertical']) == (8, 8)
                  and values['area'] == 'machine' and values['mode'] == 'AUTO'
                  and values['keyboard'] == 60 and values['typed'] == 'G90' and values['dials'] == 3
                  and values['selected'] == 'DMU75_DEMO.MPF' and not values['running'])
        (ROOT / '.codex/operate-qt-report.json').write_text(json.dumps({'pass': passed, **values}, ensure_ascii=False, indent=2), encoding='utf-8')
        window.grab().save(str(ROOT / 'screenshots/operate-qt-20261125.png'))
        app.exit(0 if passed else 1)
    elif time.monotonic() < end:
        QTimer.singleShot(350, check)
    else:
        print('Qt 未在时限内载入五轴装配与面板。', flush=True)
        app.exit(1)


QTimer.singleShot(350, check)
status = app.exec()
delete(page)
delete(window.web)
delete(window)
sys.exit(status)
