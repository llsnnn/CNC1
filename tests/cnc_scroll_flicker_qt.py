"""2026-11-12；Codex。实际 Qt 窗口中的 CNC 面板滚动合成诊断。"""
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
from PySide6.QtCore import QPoint, QPointF, QTimer
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication
from shiboken6 import delete
from desktop import DATA, ROOT, QuietHandler, StudioWindow


app = QApplication(sys.argv[:1])
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
window = StudioWindow(f"http://127.0.0.1:{server.server_port}/")
window.show()
page = window.web.page()
report = {"date": "2026-11-12", "executor": "Codex", "runtime": "PySide6 Qt WebEngine", "samples": [], "errors": []}
finished = False
wheel_position = None
previous_scroll = None
scroll_changes = 0
canvas_frame_hashes = []
composited_frame_hashes = []


def finish(error=None):
    global finished
    if finished:
        return
    finished = True
    if error:
        report["errors"].append(str(error))
    report["pass"] = not report["errors"]
    report["input"] = "PySide6 QTest.wheelEvent(QWindow)"
    (DATA / "cnc-scroll-flicker-diagnostic.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(("PASS" if report["pass"] else "FAIL") + f" CNC滚动诊断 {len(report['samples'])} 帧；异常 {report['errors']}", flush=True)
    window.close()
    app.exit(0 if report["pass"] else 1)


def run(script, callback, delay=60):
    QTimer.singleShot(delay, lambda: page.runJavaScript(script, callback))


def ready(value):
    if value != "ready":
        run("window.studio?.state.loaded ? 'ready' : 'waiting'", ready, 100)
        return
    page.runJavaScript("""
      (() => {
        const s=studio.scene, oldResize=s.resize.bind(s), oldRender=s.renderer.render.bind(s.renderer);
        window.__scrollDiag={resize:0,render:0,loss:0};
        s.resize=()=>{window.__scrollDiag.resize++;return oldResize();};
        s.renderer.render=(...args)=>{window.__scrollDiag.render++;return oldRender(...args);};
        new MutationObserver(records=>{window.__scrollDiag.resets+=records.length;})
          .observe(s.renderer.domElement,{attributes:true,attributeFilter:['width','height']});
        window.__scrollDiag.resets=0;
        s.animateMachine=()=>{};
        s.setCuttingActive(false); s.setSpindleRunning(false);
        window.__scrollDiag.renderer=s.renderer;
        s.renderer.domElement.addEventListener('webglcontextlost',()=>window.__scrollDiag.loss++);
        // 闪烁诊断隔离桌面合成：冻结动画循环，比较静止机床画面；动画另由机床联动回归覆盖。
        s.renderer.setAnimationLoop(null);
        s.controls.enableDamping=false;
        s.controls.enabled=false;
        s.renderer.render(s.scene,s.camera);
      })();
    """)
    run("document.querySelector('[data-page=cnc]').click(); 'ok'", opened, 160)


def opened(_value):
    run("document.querySelector('#drawer')?.open ? 'ready' : 'waiting'", after_open, 120)


def after_open(value):
    if value != "ready":
        run("document.querySelector('#drawer')?.open ? 'ready' : 'waiting'", after_open, 100)
        return
    script = """
      (() => {
        const d=document.querySelector('#drawer-body'), h=document.querySelector('.drawer-head'), c=studio.scene.renderer.domElement;
        const r=c.getBoundingClientRect(), header=h.getBoundingClientRect();
        return JSON.stringify({scroll:d.scrollTop,scrollHeight:d.scrollHeight,clientHeight:d.clientHeight,
          canvas:[r.x,r.y,r.width,r.height],header:[header.x,header.y,header.width,header.height],
          resize:window.__scrollDiag.resize,render:window.__scrollDiag.render,loss:window.__scrollDiag.loss,
          resets:window.__scrollDiag.resets,gl:studio.scene.renderer.getContext().isContextLost()});
      })()
    """
    page.runJavaScript(script, lambda value: start_scroll(json.loads(value)))


def start_scroll(initial):
    global wheel_position, previous_scroll
    report["initial"] = initial
    assert initial["scrollHeight"] > initial["clientHeight"], "CNC 正文没有可滚动内容"
    assert initial["canvas"][0] >= initial["header"][0] + initial["header"][2], "机床画布与 CNC 面板横向重叠"
    page.runJavaScript("window.__scrollDiag.resets=0")
    wheel_position = QPointF(initial["header"][0] + initial["header"][2] / 2, initial["header"][1] + 280)
    # QWindow 接收坐标相对原生窗口客户区；Qt 的测试滚轮会走实际事件分发路径。
    wheel_position = QPointF(wheel_position.x(), wheel_position.y())
    previous_scroll = initial["scroll"]
    # 让页面先稳定，随后用真实滚轮事件滚动面板内部，而不是改 scrollTop 代替用户行为。
    js = "document.querySelector('#drawer-body').scrollTop=0; 'ready'"
    page.runJavaScript(js, lambda _value: QTimer.singleShot(250, scroll_step))


def scroll_step():
    global previous_scroll
    if len(report["samples"]) >= 80:
        validate_result()
        return
    # 接近面板底部时向上滚，其他位置向下滚，确保采样期间持续发生真实滚动。
    page.runJavaScript("""(() => {const d=document.querySelector('#drawer-body');
      return JSON.stringify({scroll:d.scrollTop,max:d.scrollHeight-d.clientHeight});})()""",
      lambda value: send_wheel(json.loads(value)))


def send_wheel(state):
    global previous_scroll
    direction = 1 if state["scroll"] >= state["max"] - 1 else -1
    QTest.wheelEvent(window.windowHandle(), wheel_position, QPoint(0, direction * 120))
    previous_scroll = state["scroll"]
    QTimer.singleShot(65, sample_frame)


def sample_frame():
    global scroll_changes, previous_scroll
    pixmap = window.web.grab()
    image = pixmap.toImage()
    run("""
      (() => {const d=document.querySelector('#drawer-body'),renderer=studio.scene.renderer,c=renderer.domElement,r=c.getBoundingClientRect();
        const gl=renderer.getContext(),pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
        gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        let hash=2166136261;for(let i=0;i<pixels.length;i+=4096)hash=Math.imul(hash^pixels[i],16777619);
        return JSON.stringify({scroll:d.scrollTop,scrollHeight:d.scrollHeight,clientHeight:d.clientHeight,
          canvas:[r.x,r.y,r.width,r.height],resize:window.__scrollDiag.resize,render:window.__scrollDiag.render,
          webglPixels:(hash>>>0).toString(16),resets:window.__scrollDiag.resets,loss:window.__scrollDiag.loss,gl:gl.isContextLost()});})()
    """, lambda value: sampled(json.loads(value), image))


def sampled(state, image):
    global scroll_changes, previous_scroll
    if state["scroll"] != previous_scroll:
        scroll_changes += 1
    previous_scroll = state["scroll"]
    ratio = window.web.devicePixelRatioF()
    x, y, width, height = state["canvas"]
    crop = image.copy(round(x * ratio), round(y * ratio), round(width * ratio), round(height * ratio))
    digest = hashlib.sha256(bytes(crop.constBits())).hexdigest()
    canvas_frame_hashes.append(state["webglPixels"])
    composited_frame_hashes.append(digest)
    state["canvasFrame"] = digest
    report["samples"].append(state)
    if len(report["samples"]) == 1:
        # 首次真实滚轮采样后再抓图，确保 Qt WebEngine 已完成停靠面板重绘。
        window.grab().save(str(ROOT / "screenshots/cnc-scroll-qt.png"))
    if len(report["samples"]) % 20 == 0:
        print(f"SAMPLE {len(report['samples'])} scroll={state['scroll']} 变化={scroll_changes} resize={state['resize']}", flush=True)
    if state["loss"] or state["gl"]:
        finish("WebGL 上下文在面板滚动中丢失")
        return
    if (state["canvas"] != report["initial"]["canvas"] or state["resets"]
            or state["resize"] != report["initial"]["resize"]):
        finish("滚动期间机床画布尺寸/位置改变或 WebGL 缓冲被重置")
        return
    if state["render"] != report["initial"]["render"]:
        finish("滚动期间机床动画循环仍在渲染，无法隔离比较静止画面")
        return
    QTimer.singleShot(12, scroll_step)


def validate_result():
    if scroll_changes < 40:
        finish(f"实际滚动变化只有 {scroll_changes} 次，未覆盖连续滚动")
        return
    if len(set(canvas_frame_hashes)) != 1:
        finish(f"静止机床 WebGL 像素在滚动期间发生变化：{len(set(canvas_frame_hashes))} 种画面")
        return
    samples = report["samples"]
    if any(item["loss"] or item["gl"] or item["resets"] for item in samples):
        finish("WebGL 上下文丢失或滚动重置了画布缓冲")
        return
    report["scrollChanges"] = scroll_changes
    report["uniqueCanvasFrames"] = len(set(canvas_frame_hashes))
    report["uniqueQtCompositeFrames"] = len(set(composited_frame_hashes))
    report["final"] = samples[-1]
    finish()


run("window.studio?.state.loaded ? 'ready' : 'waiting'", ready, 300)
QTimer.singleShot(45000, lambda: finish("滚动诊断超时"))
try:
    exit_code = app.exec()
finally:
    delete(window.web.page())
    delete(window.web)
    delete(window)
    server.shutdown()
    server.server_close()
raise SystemExit(exit_code)
