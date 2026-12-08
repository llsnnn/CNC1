"""日期：2026-11-09；Codex。注入文件选择结果，验证Qt桥的真实编码与磁盘读写。"""
import json
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PySide6.QtCore import QCoreApplication
from desktop import NativeBridge, DATA

app = QCoreApplication([])
bridge = NativeBridge(None)
events = []
bridge.result.connect(lambda value: events.append(json.loads(value)))


source = 'G21G90\n(中文程序)\nG0X10Y20Z30\nM30\n'
for encoding in ['utf-8-sig', 'gb18030']:
    path = DATA/f'qt-file-{encoding}.cnc'
    path.write_text(source, encoding=encoding)
    with patch('desktop.QFileDialog.getOpenFileName', return_value=(str(path), '')):
        bridge.openProgram()
    assert events[-1]['type'] == 'program'
    assert events[-1]['text'].replace('\r\n', '\n') == source
    print(f'PASS Qt桥读取 {encoding}')

target = DATA/'qt-save-verified.cnc'
with patch('desktop.QFileDialog.getSaveFileName', return_value=(str(target), '')):
    bridge.saveText(target.name, source)
assert events[-1]['type'] == 'saved'
assert target.read_text(encoding='utf-8') == source
print('PASS Qt桥保存 UTF-8')
report = {'date': '2026-11-09', 'executor': 'Codex', 'passed': 3, 'failed': 0, 'checks': ['UTF8 BOM读取', 'GB18030读取', 'UTF8保存'], 'method': '仅替换文件选择结果；实际执行NativeBridge与磁盘读写。Windows文件选择器的鼠标交互未自动验证。'}
(DATA/'qt-file-test-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
