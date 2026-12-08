"""2026-11-12；Codex。在实际 Qt 窗口验证对刀视图、模型动画及合成声音。"""
from functools import partial
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
import threading
import time

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PySide6.QtCore import QTimer, QPoint, Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication
from shiboken6 import delete
from desktop import ROOT, DATA, QuietHandler, StudioWindow

app = QApplication(sys.argv[:1])
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
window = StudioWindow(f"http://127.0.0.1:{server.server_port}/")
window.show()
page = window.web.page()
report = {"date": "2026-11-12", "executor": "Codex", "runtime": "PySide6 Qt WebEngine", "checks": [], "errors": [], "samples": {}}
finished = False
last_wait = None


def finish(error=None):
    global finished
    if finished:
        return
    finished = True
    if error:
        report["errors"].append(str(error))
    report["pass"] = not report["errors"] and len(report["checks"]) >= 6
    (DATA / "live-machining-qt-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(("PASS " if report["pass"] else "FAIL ") + f"Qt 对刀/动画/声音 {len(report['checks'])} 项；异常 {report['errors']}", flush=True)
    window.close()
    app.exit(0 if report["pass"] else 1)


def run(script, callback, delay=120):
    def complete(raw):
        try:
            callback(raw)
        except Exception as error:
            finish(error)
    QTimer.singleShot(delay, lambda: page.runJavaScript(script, complete))


def native_click(selector, callback):
    """真实鼠标手势解锁声音；不以程序化 click 代替音频验证。"""
    script = f"""(() => {{const el=document.querySelector({json.dumps(selector)}); el.scrollIntoView({{block:'nearest'}});const r=el.getBoundingClientRect(); return JSON.stringify([r.x+r.width/2,r.y+r.height/2]);}})()"""
    def clicked(raw):
        x, y = json.loads(raw)
        # WebEngine 的鼠标接收者是渲染子控件，视图外壳不会转发 QTest 事件。
        receiver = window.web.focusProxy() or window.web
        point = receiver.mapFrom(window.web, QPoint(round(x), round(y)))
        QTest.mouseClick(receiver, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier, point)
        QTimer.singleShot(150, callback)
    run(script, clicked, 30)


def wait_until(expression, callback, started=None):
    """分阶段超时并保存真实页面状态，避免静默等待到总超时。"""
    global last_wait
    if finished:
        return
    started = started or time.monotonic()
    if last_wait != expression:
        last_wait = expression
        print("WAIT Qt " + expression, flush=True)
    script = f"""JSON.stringify({{ready:Boolean({expression}),drawer:document.querySelector('#drawer')?.open,
      loaded:window.studio?.state.loaded,power:window.studio?.state.machinePower,servo:window.studio?.state.servoReady,
      running:window.studio?.state.running,referenced:window.studio?.state.referenced,
      audio:window.studio?.getAudio()?.context.state,errors:window.__liveErrors}})"""
    def received(raw):
        snap = json.loads(raw)
        report["last_wait"] = {"expression": expression, "state": snap}
        if snap["ready"]:
            callback()
        elif time.monotonic() - started > 30:
            finish(f"阶段等待超时：{expression}；状态：{snap}")
        else:
            QTimer.singleShot(150, lambda: wait_until(expression, callback, started))
    run(script, received)


def check(name):
    report["checks"].append(name)
    print("PASS Qt " + name, flush=True)


SNAP = """
(() => {
  const s=studio.scene, a=studio.getAudio(), d=new Float32Array(2048), c=s.renderer.domElement.getBoundingClientRect(), box=document.querySelector('#drawer').getBoundingClientRect();
  if(a)a.analyser.getFloatTimeDomainData(d);
  const v=s.tool.getWorldPosition(s.controls.target.clone()).project(s.camera);
  const x=c.x+(v.x+1)*c.width/2,y=c.y+(1-v.y)*c.height/2;
  return JSON.stringify({power:studio.state.machinePower,servo:studio.state.servoReady,manual:studio.state.manualPosition,
    angle:s.axes.rotor?.rotation.y,toolAngle:s.tool.rotation.y,table:s.axes.table?.position.toArray(),spindle:s.spindleRunning,cutting:s.cuttingActive,
    cut:s.inspectMaterialRemoval(),chips:s.chips.filter(x=>x.mesh.visible).length,
    audio:a?{state:a.context.state,rms:Math.sqrt(d.reduce((sum,x)=>sum+x*x,0)/d.length),cutting:a.cuttingGain.gain.value,spindle:a.spindleGain.gain.value}:null,
    tip:{x,y,hit:document.elementFromPoint(x,y)?.tagName},drawer:box.toJSON(),modal:document.querySelector('#drawer').matches(':modal'),
    same:s.renderer===window.__liveRenderer,errors:window.__liveErrors,contextLost:s.renderer.getContext().isContextLost()});
})()
"""


def stop_done(raw):
    snap = json.loads(raw)
    report["samples"]["stopped"] = snap
    assert not snap["spindle"] and not snap["cutting"], "急停后仍有主轴或切削动画"
    assert snap["audio"]["rms"] < 1e-5, snap["audio"]
    assert snap["same"] and not snap["contextLost"] and not snap["errors"], snap
    check("急停关闭机械反馈，renderer 与 WebGL 上下文保留")
    finish()


def hold_done(raw):
    snap = json.loads(raw)
    report["samples"]["hold"] = snap
    assert not snap["cutting"] and snap["spindle"], "进给保持时切削与主轴状态错误"
    assert snap["audio"]["cutting"] < .0001, snap["audio"]
    check("保持停止切削声与切屑生成，主轴继续运转")
    page.runJavaScript("document.querySelector('#cnc-estop').click()")
    run(SNAP, stop_done, 800)


def cutting_done(raw):
    snap = json.loads(raw)
    report["samples"]["cutting"] = snap
    assert snap["cut"]["maxDepthMm"] > 0 and snap["chips"] > 0, snap
    assert snap["audio"]["rms"] > .0001 and snap["audio"]["cutting"] > .01, snap["audio"]
    window.grab().save(str(ROOT / "screenshots/live-cnc-qt-cutting.png"))
    check("实际去料产生可见切屑与非零切削声音波形")
    page.runJavaScript("document.querySelector('#cnc-stop').click()")
    run(SNAP, hold_done, 650)


def cutting_ready():
    wait_until("studio.scene.cuttingActive && studio.scene.chips.some(c=>c.mesh.visible) && studio.getAudio().cuttingGain.gain.value > .01", lambda: run(SNAP, cutting_done, 0))


def load_cut():
    code = "G21G17G90G54\nG0X20Y20Z6\nS800M3\nG1Z-2F1200\nX60F200\nY60\nM5\nM30"
    script = f"studio.applyFile('QT-LIVE.cnc',{json.dumps(code)});document.querySelector('[data-page=cnc]').click();document.querySelector('[data-mode=AUTO]').click();document.querySelector('#cnc-tool-view').click();"
    page.runJavaScript(script)
    native_click("#cnc-cycle-start", cutting_ready)


def audio_done(raw):
    snap = json.loads(raw)
    report["samples"]["spindle"] = snap
    before = report["samples"]["jog"]
    assert snap["angle"] != before["angle"] and snap["toolAngle"] != before["toolAngle"], "主轴或刀具未旋转"
    assert snap["audio"]["state"] == "running" and snap["audio"]["rms"] > .0001, snap["audio"]
    check("实际桌面主轴/铣刀旋转，Web Audio 输出非零波形")
    load_cut()


def jog_done(raw):
    snap = json.loads(raw)
    report["samples"]["jog"] = snap
    before = report["samples"]["visible"]
    assert abs(snap["manual"][0] - before["manual"][0] - 1) < 1e-6, snap
    assert abs(snap["table"][0] - before["table"][0] + 2.1) < 1e-6, snap
    check("点动通过真实操作面板同步到模型工作台")
    native_click("#cnc-spindle", lambda: run(SNAP, audio_done, 800))


def visible_done(raw):
    snap = json.loads(raw)
    report["samples"]["visible"] = snap
    assert not snap["modal"] and snap["tip"]["hit"] == "CANVAS", snap
    assert snap["tip"]["x"] > snap["drawer"]["right"], snap
    check("CNC 停靠时刀尖无遮挡，画布可以接收操作")
    window.grab().save(str(ROOT / "screenshots/live-cnc-qt.png"))
    page.runJavaScript("document.querySelector('[data-mode=JOG]').click();document.querySelector('[data-jog-step=\"1\"]').click();document.querySelector('[data-jog=X][data-direction=\"1\"]').click()")
    run(SNAP, jog_done)


def referenced():
    page.runJavaScript("document.querySelector('#cnc-tool-view').click()")
    run(SNAP, visible_done, 250)


def boot():
    page.runJavaScript("document.querySelector('#cnc-power').click();document.querySelector('#cnc-cycle-reset').click();document.querySelector('#cnc-servo').click();document.querySelector('[data-mode=REF]').click();document.querySelector('#cnc-home').click()")
    wait_until("!studio.state.running && studio.state.referenced.every(Boolean)", referenced)


def ready():
    page.runJavaScript("window.__liveRenderer=studio.scene.renderer;window.__liveErrors=[];window.addEventListener('error',e=>window.__liveErrors.push(e.message));studio.scene.renderer.shadowMap.enabled=false;")
    native_click("[data-page=cnc]", boot)


wait_until("window.studio?.state.loaded", ready)
QTimer.singleShot(150000, lambda: finish("150 秒测试超时"))
try:
    exit_code = app.exec()
finally:
    delete(window.web.page())
    delete(window.web)
    delete(window)
    server.shutdown()
    server.server_close()
raise SystemExit(exit_code)
