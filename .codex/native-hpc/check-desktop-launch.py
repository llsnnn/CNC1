"""2026-12-07 Codex。使用独立 Qt profile 验证实际桌面入口与原生选项。"""

import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / ".codex/native-hpc/raw"
sys.path.insert(0, str(ROOT))
import desktop
from PySide6.QtCore import QTimer


def main():
    assert Path.cwd() == ROOT
    backend = sys.argv[1]
    assert backend in ("default", "native-cuda")
    data = RAW / f"h2-desktop-launch-{backend}"
    data.mkdir(exist_ok=False)
    desktop.DATA = data
    parent = desktop.StudioWindow
    result = {}

    class CheckedWindow(parent):
        def __init__(self, url):
            super().__init__(url)
            self.web.loadFinished.connect(self.observe)

        def observe(self, loaded):
            if not loaded:
                return
            self.web.page().runJavaScript(
                "JSON.stringify({backend: new URLSearchParams(location.search).get('voxelBackend'), "
                "ready: Boolean(window.studio?.state), canvas: Boolean(document.querySelector('canvas'))})",
                self.checked,
            )

        def checked(self, value):
            if not isinstance(value, str):
                return
            current = json.loads(value)
            if not (current["ready"] and current["canvas"]):
                QTimer.singleShot(100, lambda: self.observe(True))
                return
            result.update(current)
            QTimer.singleShot(0, self.close)

    desktop.StudioWindow = CheckedWindow
    sys.argv = [str(ROOT / "desktop.py"), "--quit-after", "30"]
    if backend != "default":
        sys.argv.extend(["--voxel-backend", backend])
    exit_code = desktop.main()
    assert exit_code == 0 and result["ready"] and result["canvas"]
    expected = None if backend == "default" else backend
    assert result["backend"] == expected
    result.update(exitCode=exit_code, command=sys.argv, server=json.loads((data / "server.json").read_text(encoding="utf-8")))
    (data / "launch.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
