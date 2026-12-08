"""2026-11-23，Codex。真实 Qt WebEngine 的程序导入、文件下载、取消及错误反馈。"""
from functools import partial
import hashlib
import json
from pathlib import Path
import sys
from tempfile import mkdtemp
import threading
import time
from unittest.mock import patch

from PySide6.QtCore import QPoint, Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication
from shiboken6 import delete

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import desktop

run_dir = Path(mkdtemp(prefix="qt-files-", dir=ROOT / ".codex"))
desktop.DATA = run_dir / "profile"
desktop.DATA.mkdir()
outputs = run_dir / "exports"
outputs.mkdir()
report_file = ROOT / ".codex/qt-files-resume.json"
report = {"date": "2026-11-23", "executor": "Codex", "run": str(run_dir), "checks": [],
          "method": "实际 Qt 窗口与控件、文件输入和 WebEngine 下载；仅替换原生文件选择结果。"}
app = QApplication([])
server = desktop.StudioHTTPServer(("127.0.0.1", 0), partial(desktop.QuietHandler, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
open_paths = []
save_paths = []
choices = []


class TestPage(desktop.StudioPage):
    def chooseFiles(self, mode, old_files, mime):
        return [str(open_paths.pop(0))]


def choose_save(parent, title, suggested):
    choices.append(Path(suggested).name)
    return str(save_paths.pop(0)), ""


def wait_for(predicate, description, seconds=25):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return
        QTest.qWait(50)
    raise RuntimeError(f"等待超时：{description}")


def js(script):
    values = []
    page.runJavaScript(script, lambda value: values.append(value))
    wait_for(lambda: values, "页面返回 JavaScript 结果", 10)
    return values[0]


def click(selector):
    pos = js(f"""(() => {{const el=document.querySelector({json.dumps(selector)});
        el.scrollIntoView({{block:'nearest'}});const r=el.getBoundingClientRect();
        return JSON.stringify([r.x+r.width/2,r.y+r.height/2]);}})()""")
    x, y = json.loads(pos)
    receiver = window.web.focusProxy() or window.web
    QTest.mouseClick(receiver, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier,
                     receiver.mapFrom(window.web, QPoint(round(x), round(y))))


def check(name, **details):
    report["checks"].append({"name": name, **details})
    print("PASS " + name, flush=True)


def content_hash(data):
    return hashlib.sha256(data).hexdigest()


with patch.object(desktop, "StudioPage", TestPage), patch.object(desktop.QFileDialog, "getSaveFileName", choose_save):
    window = desktop.StudioWindow(f"http://127.0.0.1:{server.server_port}/")
    window.show()
    page = window.web.page()
    report["downloads"] = []

    def observe(request):
        entry = {"name": request.suggestedFileName(), "states": [request.state().name]}
        report["downloads"].append(entry)
        request.stateChanged.connect(lambda state: entry["states"].append(state.name))

    page.profile().downloadRequested.connect(observe)
    try:
        wait_for(lambda: js("Boolean(window.studio?.state.loaded)"), "机床界面就绪", 45)
        source = "G21 G90\n(中文程序：铣削验证)\nG0 X10 Y20 Z30\nM30\n"
        for encoding in ["utf-8-sig", "gb18030"]:
            path = run_dir / ("中文样例-" + encoding + ".cnc")
            path.write_bytes(source.encode(encoding))
            open_paths.append(path)
            js("document.querySelector('[data-page=project]').click()")
            click("#project-import")
            wait_for(lambda: js("studio.state.name") == path.name, f"打开 {encoding}")
            assert js("studio.state.text") == source
            check(f"Qt 载入 {encoding} 的中文 NC", file=path.name)

        # 第一项覆盖已有目标，确认真实下载没有自动另存为同名括号编号。
        nc = outputs / "另存中文.cnc"
        nc.write_bytes(b"previous-content")
        save_paths.append(nc)
        js("document.querySelector('[data-page=program]').click()")
        click("#export-editor")
        wait_for(lambda: window.statusBar().currentMessage() == f"已保存：{nc}", "NC 保存终态")
        assert nc.read_bytes() == source.encode("utf-8")
        assert choices[-1] == path.name
        check("网页导出 UTF-8 NC 并覆盖所选文件", bytes=nc.stat().st_size, sha256=content_hash(nc.read_bytes()))

        config = outputs / "中文工作区.bo-cnc.json"
        save_paths.append(config)
        expected = js("JSON.stringify(studio.exportWorkspace(), null, 2)").encode("utf-8")
        js("document.querySelector('[data-page=project]').click()")
        click("#project-export")
        wait_for(lambda: window.statusBar().currentMessage() == f"已保存：{config}", "工作区保存终态")
        assert config.read_bytes() == expected
        assert json.loads(expected)["program"] == {"name": path.name, "text": source}
        assert choices[-1] == "workspace.bo-cnc.json"
        check("网页导出工作区与页面序列化结果逐字节一致", bytes=len(expected), sha256=content_hash(expected))

        before = {p.name: p.read_bytes() for p in outputs.iterdir()}
        save_paths.append("")
        click("#project-export")
        wait_for(lambda: window.statusBar().currentMessage() == "已取消导出", "取消下载")
        assert before == {p.name: p.read_bytes() for p in outputs.iterdir()}
        check("取消不新增或覆盖导出文件")

        # 尝试在普通文件下创建子文件，触发真实 WebEngine 磁盘错误。
        save_paths.append(nc / "无法保存.json")
        click("#project-export")
        wait_for(lambda: window.statusBar().currentMessage().startswith("导出失败："), "下载中断反馈")
        assert before == {p.name: p.read_bytes() for p in outputs.iterdir()}
        assert not save_paths and not open_paths
        check("目标不可写时按 WebEngine 的终态反馈失败", message=window.statusBar().currentMessage())
        report["passed"] = True
    except Exception as error:
        report["passed"] = False
        report["error"] = repr(error)
        report["lastMessage"] = window.statusBar().currentMessage()
        raise
    finally:
        report_file.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        delete(page)
        delete(window.web)
        delete(window)
        server.shutdown()
        server.server_close()
