"""确认实际 Qt 桌面窗口能用 CUDA 在 0.5 mm 叶轮毛坯上提交实体更新。"""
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

desktop.DATA = ROOT / ".codex/voxel-cuda-qt-profile"
desktop.DATA.mkdir(exist_ok=True)
app = QApplication([])
window = desktop.StudioWindow(sys.argv[1])
window.show()
page = window.web.page()
deadline = time.monotonic() + 130


def tick():
    page.runJavaScript("""(() => {
      if (!window.studio?.state.loaded) return '';
      const { state, scene } = studio;
      const context = window.voxelCudaQt ??= { phase: 'open' };
      const metrics = scene.inspectMaterialRemoval();
      if (context.phase === 'open') {
        context.phase = 'workspace-loading';
        fetch('./demo/DMU75_IMPELLER_ROUGH_SIM.bo-cnc.json')
          .then(response => { if (!response.ok) throw new Error('叶轮工作区读取失败：' + response.status); return response.json(); })
          .then(workspace => studio.applyWorkspace(workspace))
          .catch(error => { context.failure = error.message; });
      } else if (context.phase === 'workspace-loading' && context.failure) {
        return JSON.stringify({ failure: context.failure });
      } else if (context.phase === 'workspace-loading' && !state.modelLoading && state.name === 'DMU75_IMPELLER_ROUGH_SIM.MPF') {
        context.phase = 'workspace';
      } else if (context.phase === 'workspace' && !state.modelLoading && state.name === 'DMU75_IMPELLER_ROUGH_SIM.MPF') {
        document.querySelector('[data-page=settings]').click();
        document.querySelector('#setting-stock').click();
        document.querySelector('#voxel-resolution').value = '0.5';
        document.querySelector('#stock-form').requestSubmit();
        context.phase = 'prepare';
      } else if (context.phase === 'prepare' && scene.voxelBaselineReady && metrics.voxelResolutionMm === .5) {
        if (scene.voxelGpu?.status?.available === false) return JSON.stringify({ failure: scene.voxelGpu.status });
        if (!metrics.gpuAvailable) return '';
        context.phase = 'cut';
        context.initialFrame = scene.renderer.info.render.frame;
        const firstCut = state.points.findIndex((point, index) => index > 0 && !point.rapid && point.spindle > 0);
        context.target = (firstCut + 300) / (state.points.length - 1);
        context.started = performance.now();
      }
      if (context.phase !== 'cut') return '';
      if (scene.voxelGpu?.status?.available === false) return JSON.stringify({ failure: scene.voxelGpu.status, metrics });
      if (metrics.gpuBatches > 0 && metrics.displayedRemovedVoxels > 0 && !metrics.meshPending &&
          metrics.displayedProgress >= context.target - 1e-9 && scene.renderer.info.render.frame > context.initialFrame) {
        return JSON.stringify({ passed: true, elapsedMs: performance.now() - context.started,
          target: context.target, metrics, shape: scene.stockShape, stockTriangles: scene.voxelGroup.children.reduce(
            (sum, mesh) => sum + mesh.geometry.index.count / 3, 0), renderFrame: scene.renderer.info.render.frame });
      }
      scene.updateMaterialRemoval(state.points, context.target, 7, { realtime: true });
      return '';
    })()""", receive)


def receive(raw):
    if raw:
        result = json.loads(raw)
        (ROOT / ".codex/voxel-cuda-qt.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps(result, ensure_ascii=True), flush=True)
        app.exit(0 if result.get("passed") else 1)
    elif time.monotonic() >= deadline:
        print("Qt CUDA 去料验证超时", flush=True)
        app.exit(1)
    else:
        QTimer.singleShot(120, tick)


QTimer.singleShot(300, tick)
exit_code = app.exec()
delete(page)
delete(window.web)
delete(window)
sys.exit(exit_code)
