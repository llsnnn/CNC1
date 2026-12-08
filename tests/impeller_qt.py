"""在隔离存储的真实桌面宿主中载入完整叶轮工作区。日期：2026-11-19，Codex。"""
import json
from pathlib import Path
import sys
import time

from PySide6.QtCore import QTimer
from PySide6.QtWidgets import QApplication
from shiboken6 import delete

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import desktop

# 验证不写入用户的 data/web-storage。
desktop.DATA = ROOT / ".codex/impeller-qt-profile"
desktop.DATA.mkdir(exist_ok=True)
app = QApplication([])
window = desktop.StudioWindow(sys.argv[1])
window.show()
page = window.web.page()
deadline = time.monotonic() + 120


def check():
    page.runJavaScript("""(() => {
      if (!window.studio?.state.loaded) return '';
      if (!window.impellerQtStarted) {
        window.impellerQtStarted=true;
        fetch('./demo/DMU75_IMPELLER_FULL_SIM.bo-cnc.json')
          .then(response => { if (!response.ok) throw new Error('叶轮工作区读取失败：' + response.status); return response.json(); })
          .then(workspace => studio.applyWorkspace(workspace))
          .catch(error => { window.impellerQtError = error.message; });
        return '';
      }
      if (window.impellerQtError) return JSON.stringify({failure: window.impellerQtError});
      if(studio.state.name!=='DMU75_IMPELLER_FULL_SIM.MPF' || studio.state.modelLoading) return '';
      if(!studio.scene.voxelBaselineReady || studio.scene.inspectMaterialRemoval().meshPending) return '';
      return JSON.stringify({name:studio.state.name,profile:studio.state.controllerProfile,
        model:studio.scene.modelId,issue:studio.state.issue,points:studio.state.points.length,
        shape:studio.scene.stockShape,sweep:studio.scene.stockSweepOnly,dimensions:studio.scene.stockDimensions,
        bore:studio.scene.voxelStock.isSolidAt([0,0,-1]),cap:studio.scene.voxelStock.isSolidAt([15,0,-1]),
        outerTop:studio.scene.voxelStock.isSolidAt([60,0,-1]),
        removal:studio.scene.inspectMaterialRemoval(),
        guideIssue:studio.scene.validateModelMotion(studio.state.points),
        material:document.querySelector('#stock-summary').textContent,
        webGL:!studio.scene.renderer.getContext().isContextLost()});
    })()""", received)


def received(raw):
    if raw:
        result = json.loads(raw)
        passed = (result["profile"] == "sinumerik-840dsl" and result["model"] == "dmg75-sinumerik-5x"
                  and result["issue"] is None and result["points"] > 280000
                  and result["shape"] == "impeller-preform" and not result["sweep"]
                  and result["removal"]["voxelResolutionMm"] in (0.5, 1) and result["removal"]["removedVoxels"] == 0
                  and not result["bore"] and result["cap"] and not result["outerTop"]
                  and result["dimensions"] == [161, 161, 92] and result["guideIssue"] is None
                  and "Ti6Al4V" in result["material"] and result["webGL"])
        result["passed"] = bool(passed)
        (ROOT / ".codex/impeller-qt-report.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps(result, ensure_ascii=True), flush=True)
        window.grab().save(str(ROOT / "screenshots/impeller-qt.png"))
        app.exit(0 if passed else 1)
    elif time.monotonic() < deadline:
        QTimer.singleShot(400, check)
    else:
        print("Qt impeller workspace loading timed out", flush=True)
        app.exit(1)


QTimer.singleShot(400, check)
status = app.exec()
delete(page)
delete(window.web)
delete(window)
sys.exit(status)
