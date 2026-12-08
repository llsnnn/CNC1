"""日期：2026-11-11；Codex。使用实际桌面窗口验证菜单和画布，不开启远程调试。"""
from functools import partial
from http.server import ThreadingHTTPServer
import hashlib
import json
from pathlib import Path
import sys
import threading

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PySide6.QtCore import QTimer, QRect
from PySide6.QtWidgets import QApplication
from shiboken6 import delete
from desktop import ROOT, DATA, QuietHandler, StudioWindow


app = QApplication(sys.argv[:1])
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
window = StudioWindow(f"http://127.0.0.1:{server.server_port}/")
window.show()
page = window.web.page()
menus = ["cnc", "project", "program", "tools", "settings", "view"] * 20
report = {"date": "2026-11-12", "executor": "Codex", "runtime": "PySide6 Qt WebEngine", "cycles": 0, "errors": [], "titleFrames": [], "wholeWindowFrames": {}, "compositeSamples": []}
finished = False
title_rect = None
base = None

SNAPSHOT = """
(() => {
  const s = studio.scene, canvas = s.renderer.domElement, gl = s.renderer.getContext();
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const visible = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
  gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, visible);
  let painted = 0;
  for (let i = 3; i < visible.length; i += 4) if (visible[i] > 16) painted++;
  return JSON.stringify({
    sameRenderer: s.renderer === window.__qtRenderer,
    gpu: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    renderFrame: s.renderer.info.render.frame,
    topLayer: document.querySelector('#drawer').matches(':modal'),
    sameCanvas: canvas === window.__qtCanvas,
    iconsConnected: window.__qtIcons.every(n => n.isConnected),
    canvas: [canvas.width, canvas.height], rect: canvas.getBoundingClientRect().toJSON(),
    pending: document.querySelectorAll('[data-lucide]:not(svg)').length,
    contextLost: gl.isContextLost(), painted,
    losses: window.__qtContextLosses, scriptErrors: window.__qtScriptErrors,
    drawerOpen: document.querySelector('#drawer').open,
    controllerOpen: document.querySelector('#drawer').open && document.querySelector('#drawer').classList.contains('cnc-drawer'),
    drawerFilter: getComputedStyle(document.querySelector('#drawer')).backdropFilter,
    backdropFilter: getComputedStyle(document.querySelector('#drawer'), '::backdrop').backdropFilter,
    head: document.querySelector('.drawer-head').getBoundingClientRect().toJSON()
  });
})()
"""


def finish(error=None):
    """保留完整证据，先释放页面，再退出实际桌面宿主。"""
    global finished
    if finished:
        return
    finished = True
    if error:
        report["errors"].append(str(error))
    report["pass"] = not report["errors"] and report["cycles"] == len(menus)
    report["nativeCapture"] = "QScreen.grabWindow: 菜单切换期间40ms定时取样，非物理显示器逐刷新采集"
    capture_timer.stop()
    (DATA / "ui-flicker-qt-regression.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(("PASS " if report["pass"] else "FAIL ") + f"Qt WebEngine 菜单 {report['cycles']} 次；标题采样 {len(report['titleFrames'])} 帧；异常 {report['errors']}", flush=True)
    window.close()
    app.exit(0 if report["pass"] else 1)


def verify(raw):
    """菜单展开期间也检查实例、布局、像素与图标身份。"""
    snap = json.loads(raw)
    for key in ["sameRenderer", "sameCanvas", "iconsConnected"]:
        assert snap[key], f"{key} 改变"
    if not snap["controllerOpen"]:
        assert snap["canvas"] == base["canvas"], "关闭面板后画布尺寸未恢复"
        assert snap["rect"] == base["rect"], "关闭面板后画布布局未恢复"
    assert snap["pending"] == 0, "存在未转换图标"
    assert not snap["topLayer"], "普通菜单重新进入浏览器模态顶层"
    assert not snap["contextLost"] and not snap["losses"], "WebGL 上下文丢失"
    assert not snap["scriptErrors"], snap["scriptErrors"]
    assert snap["painted"] > 1000, "WebGL 画布变空"
    assert snap["drawerFilter"] == snap["backdropFilter"] == "none", "菜单仍启用背景模糊"
    return snap


def sample_composite():
    """从系统窗口合成结果采样，覆盖打开/关闭瞬间，不以DOM值代替整窗画面。"""
    if finished:
        return
    try:
        image = window.screen().grabWindow(int(window.winId())).toImage().scaled(96, 60)
        assert not image.isNull(), "原生整窗采样为空"
        white = dark = luminance = 0
        for y in range(image.height()):
            for x in range(image.width()):
                color = image.pixelColor(x, y)
                white += min(color.red(), color.green(), color.blue()) > 247
                dark += max(color.red(), color.green(), color.blue()) < 12
                luminance += (color.red() + color.green() + color.blue()) / 3
        total = image.width() * image.height()
        sample = {"cycle": report["cycles"], "white": white / total, "dark": dark / total, "mean": luminance / total}
        report["compositeSamples"].append(sample)
        assert sample["white"] < .95 and sample["dark"] < .95, f"菜单切换整窗闪白/闪黑：{sample}"
    except Exception as error:
        finish(error)


def closed(raw):
    try:
        snap = verify(raw)
        assert not snap["drawerOpen"], "关闭按钮未关闭菜单"
        report["cycles"] += 1
        report["last"] = snap
        if report["cycles"] % 30 == 0:
            print(f"PASS Qt WebEngine 菜单 {report['cycles']} 次", flush=True)
        QTimer.singleShot(50, next_menu)
    except Exception as error:
        finish(error)


def close_menu():
    page.runJavaScript("document.querySelector('#close-drawer').click()")
    QTimer.singleShot(80, lambda: page.runJavaScript(SNAPSHOT, closed))


def sample_title():
    """用原生窗口抓图比较静态标题，避免只验证 DOM。"""
    try:
        pixmap = window.web.grab()
        ratio = pixmap.devicePixelRatio()
        rect = QRect(round(title_rect["x"] * ratio), round(title_rect["y"] * ratio), round(title_rect["width"] * ratio), round(title_rect["height"] * ratio))
        image = pixmap.copy(rect).toImage()
        digest = hashlib.sha256(bytes(image.constBits())).hexdigest()
        report["titleFrames"].append(digest)
        assert len(set(report["titleFrames"])) == 1, "静态菜单标题在原生连续截图中发生变化"
        if len(report["titleFrames"]) < 6:
            QTimer.singleShot(100, sample_title)
        else:
            QTimer.singleShot(900, sample_window)
    except Exception as error:
        finish(error)


def sample_window():
    """生产帧循环保持运行，比较整窗而非只比较菜单标题；输入光标单独排除。"""
    try:
        menu = menus[report["cycles"]]
        frames = report["wholeWindowFrames"].setdefault(menu, [])
        image = window.web.grab().toImage()
        frames.append(hashlib.sha256(bytes(image.constBits())).hexdigest())
        assert len(set(frames)) == 1, f"{menu}静止整窗发生明暗变化"
        if len(frames) < 6:
            QTimer.singleShot(85, sample_window)
        else:
            window.grab().save(str(ROOT / f"screenshots/global-render-{menu}-qt.png"))
            close_menu()
    except Exception as error:
        finish(error)


def opened(raw):
    global title_rect
    try:
        snap = verify(raw)
        assert snap["drawerOpen"], "菜单未打开"
        if report["cycles"] == 0:
            title_rect = snap["head"]
            report["controllerCanvas"] = snap["canvas"]
            window.grab().save(str(ROOT / "screenshots/ui-flicker-qt-menu.png"))
            sample_title()
        elif report["cycles"] < 6:
            # 编辑器光标闪烁是预期输入反馈；失焦后采集静止窗口。
            page.runJavaScript("document.activeElement?.blur()")
            QTimer.singleShot(900, sample_window)
        else:
            if snap["controllerOpen"]:
                assert snap["canvas"] == report["controllerCanvas"], "CNC 停靠区画布尺寸不稳定"
            close_menu()
    except Exception as error:
        finish(error)


def next_menu():
    if report["cycles"] == len(menus):
        finish()
        return
    menu = menus[report["cycles"]]
    selector = "#view-menu" if menu == "view" else f'[data-page="{menu}"]'
    script = f"document.querySelector({json.dumps(selector)}).click();"
    if menu == "settings":
        script += "document.querySelector('#setting-stock').click();"
    if menu == "view":
        script += "document.querySelector('[data-camera-view=right]').click();"
    page.runJavaScript(script)
    QTimer.singleShot(230, lambda: page.runJavaScript(SNAPSHOT, opened))


def baseline(raw):
    global base
    try:
        base = json.loads(raw)
        assert base["painted"] > 1000, "场景初始为空"
        report["initial"] = base
        capture_timer.start(40)
        next_menu()
    except Exception as error:
        finish(error)


def readiness(raw):
    if raw != "ready":
        QTimer.singleShot(250, wait_ready)
        return
    page.runJavaScript("""
      window.__qtRenderer = studio.scene.renderer;
      window.__qtCanvas = studio.scene.renderer.domElement;
      window.__qtIcons = [...document.querySelectorAll('.topbar svg,.scene-controls svg,.bottom-meta svg')];
      window.__qtContextLosses = []; window.__qtScriptErrors = [];
      window.__qtCanvas.addEventListener('webglcontextlost', () => window.__qtContextLosses.push(performance.now()));
      window.addEventListener('error', e => window.__qtScriptErrors.push(e.message));
    """)
    QTimer.singleShot(1000, lambda: page.runJavaScript(SNAPSHOT, baseline))


def wait_ready():
    page.runJavaScript("window.studio?.state.loaded ? 'ready' : 'waiting'", readiness)


capture_timer = QTimer()
capture_timer.timeout.connect(sample_composite)
QTimer.singleShot(500, wait_ready)
QTimer.singleShot(180000, lambda: finish("180 秒超时"))
try:
    exit_code = app.exec()
finally:
    delete(window.web.page())
    delete(window.web)
    delete(window)
    server.shutdown()
    server.server_close()
raise SystemExit(exit_code)
