"""BO数控工作台桌面启动器：托管本地页面并提供独立窗口。"""
from __future__ import annotations

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import threading

from PySide6.QtCore import QTimer, QUrl
from PySide6.QtGui import QColor, QPalette
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineProfile, QWebEngineSettings
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import QApplication, QMainWindow
from shiboken6 import delete

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"


class QuietHandler(SimpleHTTPRequestHandler):
    """静默服务本地前端资源。"""

    # Windows 注册表可能把 .mjs 识别成 text/plain，ES 模块需要 JavaScript MIME。
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript", ".js": "text/javascript"}

    def log_message(self, *_args):
        pass

    def end_headers(self):
        # 本地源码更新立即生效，避免旧HTML/JS与新渲染代码混用。
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


class StudioPage(QWebEnginePage):
    """记录页面脚本错误，供本机排查。"""

    def javaScriptConsoleMessage(self, level, message, line, source):
        with (DATA / "web-console.log").open("a", encoding="utf-8") as handle:
            handle.write(f"{level.name}: {source}:{line} {message}\n")


class StudioWindow(QMainWindow):
    """独立数控工作台窗口。"""

    def __init__(self, url: str):
        super().__init__()
        self.setWindowTitle("BO CNC Studio")
        screen = QApplication.primaryScreen().availableGeometry()
        self.resize(min(1536, round(screen.width() * 0.94)), min(960, round(screen.height() * 0.94)))
        self.setMinimumSize(780, 620)

        profile = QWebEngineProfile("bo-cnc-studio", self)
        # 使用全新缓存目录，隔离旧界面资源；保留 web-storage 中的工作台设置。
        profile.setCachePath(str(DATA / "web-cache-bo-v2"))
        profile.setPersistentStoragePath(str(DATA / "web-storage"))
        profile.setPersistentCookiesPolicy(QWebEngineProfile.PersistentCookiesPolicy.NoPersistentCookies)

        self.web = QWebEngineView()
        background = QColor("#e8ecee")
        palette = self.web.palette()
        palette.setColor(QPalette.ColorRole.Base, background)
        palette.setColor(QPalette.ColorRole.Window, background)
        self.web.setPalette(palette)
        self.web.setAutoFillBackground(True)
        page = StudioPage(profile, self.web)
        # 原生视图与网页使用同色不透明底，加载/切换表面时不露出白色默认背景。
        page.setBackgroundColor(background)
        page.settings().setAttribute(QWebEngineSettings.WebAttribute.JavascriptEnabled, True)
        self.web.setPage(page)
        self.web.load(QUrl(url))
        self.setCentralWidget(self.web)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", action="store_true", help="只启动本地预览服务器")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--screenshot")
    parser.add_argument("--quit-after", type=int, default=0)
    args = parser.parse_args()

    DATA.mkdir(exist_ok=True)
    handler = partial(QuietHandler, directory=str(ROOT))
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler)
    url = f"http://127.0.0.1:{server.server_port}/"
    (DATA / "server.json").write_text(json.dumps({"url": url, "pid": os.getpid(), "mode": "browser" if args.browser else "desktop"}), encoding="utf-8")

    if args.browser:
        print(url, flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
        return 0

    app = QApplication(sys.argv[:1])
    app.setApplicationName("BO CNC Studio")
    app.setOrganizationName("BO")
    threading.Thread(target=server.serve_forever, daemon=True).start()
    window = StudioWindow(url)
    window.show()
    if args.screenshot:
        output = Path(args.screenshot).resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        QTimer.singleShot(12000, lambda: window.grab().save(str(output)))
    if args.quit_after:
        QTimer.singleShot(args.quit_after * 1000, window.close)
    try:
        return app.exec()
    finally:
        # 先释放页面和视图，再销毁所属 Profile，避免 WebEngine 退出顺序警告。
        delete(window.web.page())
        delete(window.web)
        delete(window)
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
