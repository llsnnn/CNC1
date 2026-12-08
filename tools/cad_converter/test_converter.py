"""日期：2026-11-17；执行者：Codex。检验转换缓存、GLB 映射和失败保留行为。"""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONVERTER = ROOT / "tools" / "cad_converter" / "convert_step.py"
SOURCE = ROOT / "haas" / "CNC.STEP"
ASSETS = ROOT / "assets" / "machines" / "haas"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class ConverterTests(unittest.TestCase):
    def test_supplied_resource_and_source_match_report(self):
        """正式资源的源哈希、独立节点和每面三角化结果保持一致。"""
        config = json.loads((ASSETS / "config.json").read_text(encoding="utf-8"))
        report = json.loads((ASSETS / "conversion-report.json").read_text(encoding="utf-8"))
        self.assertEqual(report["sourceSha256"], sha256(SOURCE))
        self.assertEqual(report["geometrySha256"], sha256(ASSETS / "haas.glb"))
        self.assertEqual(len(config["entities"]), 49)
        self.assertEqual(report["entityCount"], report["glbNodeCount"])
        self.assertEqual(report["glbNodeCount"], 49)
        self.assertEqual(sum(item["triangulatedFaceCount"] for item in report["meshStats"]), 1813)
        self.assertTrue(all(item["missingTriangulatedFaceCount"] == 0 for item in report["meshStats"]))
        self.assertTrue(all(item["occtTriangulationBoundsErrorMm"] < 0.001 for item in report["meshStats"]))
        self.assertEqual(report["invalidEntityIds"], ["entity-021", "entity-024", "entity-026"])

    def test_cache_matches_without_rewriting_geometry(self):
        """相同源、转换器和参数命中缓存，不改正式资源时间或字节。"""
        geometry = ASSETS / "haas.glb"
        before_hash = sha256(geometry)
        before_time = geometry.stat().st_mtime_ns
        result = subprocess.run(
            [sys.executable, str(CONVERTER), str(SOURCE), str(ASSETS)],
            cwd=ROOT,
            check=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('"cacheHit": true', result.stdout)
        self.assertEqual(sha256(geometry), before_hash)
        self.assertEqual(geometry.stat().st_mtime_ns, before_time)

    def test_corrupt_input_preserves_existing_output(self):
        """损坏 STEP 转换失败时，先前有效资源和报告保留原样。"""
        with tempfile.TemporaryDirectory(prefix="haas-test-", dir=ROOT / ".codex") as temporary:
            directory = Path(temporary)
            bad_source = directory / "broken.step"
            bad_source.write_text("this is not a STEP exchange file", encoding="utf-8")
            output = directory / "out"
            output.mkdir()
            for name in ("haas.glb", "config.json", "conversion-report.json"):
                (output / name).write_bytes((ASSETS / name).read_bytes())
            before = {name: sha256(output / name) for name in ("haas.glb", "config.json", "conversion-report.json")}
            result = subprocess.run(
                [sys.executable, str(CONVERTER), str(bad_source), str(output), "--force"],
                cwd=ROOT,
                check=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            self.assertNotEqual(result.returncode, 0)
            for name, digest in before.items():
                self.assertEqual(sha256(output / name), digest)
            self.assertFalse(any(output.parent.glob("haas-convert-*")))


if __name__ == "__main__":
    unittest.main(verbosity=2)
