"""BO数控工作台桌面启动器：托管本地页面并提供独立窗口。"""
from __future__ import annotations

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import sys
import threading

from PySide6.QtCore import QTimer, QUrl
from PySide6.QtGui import QColor, QPalette
from PySide6.QtWebEngineCore import QWebEngineDownloadRequest, QWebEnginePage, QWebEngineProfile, QWebEngineSettings
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import QApplication, QFileDialog, QMainWindow
from shiboken6 import delete

from native_voxel_service import NativeVoxelService
from voxel_gpu import CudaBusyError, MAX_REQUEST_BYTES, cuda_cut, cuda_status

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

    def send_voxel_data(self, status, data, mime, *, retry_after=None, native=None, server_timing=None):
        try:
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            if retry_after is not None:
                self.send_header("Retry-After", str(retry_after))
            if native is not None:
                self.send_header("X-BO-Native", json.dumps(native, ensure_ascii=True, separators=(",", ":")))
            if server_timing is not None:
                self.send_header("Server-Timing", server_timing)
            self.end_headers()
            self.wfile.write(data)
        except (ConnectionError, socket.timeout):
            # 拖动时间轴或更换毛坯时，前端可能已取消等待这批结果。
            self.close_connection = True

    def do_GET(self):
        if self.server.native_voxel.handle(self, "GET"):
            return
        if self.path != "/api/voxel-gpu":
            return super().do_GET()
        status = json.dumps(cuda_status(), ensure_ascii=False).encode("utf-8")
        self.send_voxel_data(200, status, "application/json; charset=utf-8")

    def do_POST(self):
        if self.server.native_voxel.handle(self, "POST"):
            return
        if self.path != "/api/voxel-gpu":
            return self.send_error(404)
        if self.headers.get_content_type() != "application/octet-stream":
            return self.send_error(415)
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self.send_error(400)
        if not 0 < length <= MAX_REQUEST_BYTES:
            return self.send_error(413)
        try:
            self.connection.settimeout(10)
            body = self.rfile.read(length)
            if len(body) != length:
                return self.send_error(400)
            result = cuda_cut(body)
        except (ConnectionError, socket.timeout):
            self.close_connection = True
            return
        except ValueError:
            return self.send_error(400)
        except CudaBusyError as error:
            return self.send_voxel_data(429, str(error).encode("utf-8"), "text/plain; charset=utf-8", retry_after=1)
        except RuntimeError:
            return self.send_error(503)
        self.send_voxel_data(200, result, "application/octet-stream")

    def do_PUT(self):
        if not self.server.native_voxel.handle(self, "PUT"):
            self.send_error(501)

    def do_DELETE(self):
        if not self.server.native_voxel.handle(self, "DELETE"):
            self.send_error(501)


class StudioHTTPServer(ThreadingHTTPServer):
    """为 CUDA 并发拒绝保留足够的本地连接排队空间。"""

    # 默认 TCP backlog 只有 5；8 个并发 CUDA 请求会让最后请求在进入
    # Python admission 检查前被操作系统拒绝，前端只能看到 fetch failed。
    request_queue_size = 32

    def __init__(self, *args, **kwargs):
        self.native_voxel = NativeVoxelService()
        super().__init__(*args, **kwargs)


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
        profile.downloadRequested.connect(self.save_download)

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

    def save_download(self, request: QWebEngineDownloadRequest):
        """使用原生保存框承接网页导出的 Blob，按下载终态报告结果。"""
        suggested = Path(request.downloadDirectory()) / request.suggestedFileName()
        path, _ = QFileDialog.getSaveFileName(self, "导出文件", str(suggested))
        if not path:
            request.cancel()
            self.statusBar().showMessage("已取消导出", 6000)
            return

        target = Path(path)
        request.setDownloadDirectory(str(target.parent))
        request.setDownloadFileName(target.name)

        def changed(state):
            if state == QWebEngineDownloadRequest.DownloadState.DownloadCompleted:
                message = f"已保存：{target}"
            elif state == QWebEngineDownloadRequest.DownloadState.DownloadCancelled:
                # 选择目标后，Chromium 对无法写入的目录也可能返回 Cancelled。
                message = f"导出失败：下载已中止，未能保存到 {target}"
            elif state == QWebEngineDownloadRequest.DownloadState.DownloadInterrupted:
                message = f"导出失败：{request.interruptReasonString()}"
            else:
                return
            self.statusBar().showMessage(message, 10000)
            request.deleteLater()

        # 某些磁盘错误仍可重试，会先进入 Interrupted 而不会立即标为 finished。
        request.stateChanged.connect(changed)
        request.accept()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", action="store_true", help="只启动本地预览服务器")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--voxel-backend", choices=("native-cpu", "native-cuda"), help="选择实验性原生体素后端")
    parser.add_argument("--screenshot")
    parser.add_argument("--quit-after", type=int, default=0)
    args = parser.parse_args()

    DATA.mkdir(exist_ok=True)
    handler = partial(QuietHandler, directory=str(ROOT))
    server = StudioHTTPServer(("127.0.0.1", args.port), handler)
    url = f"http://127.0.0.1:{server.server_port}/"
    if args.voxel_backend:
        url += f"?voxelBackend={args.voxel_backend}"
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
