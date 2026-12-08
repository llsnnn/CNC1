"""以实际重复实体中心拟合刀库分度圆，仅报告源几何证据。"""
import json
import math
from datetime import datetime, timezone
from pathlib import Path

root = Path(__file__).resolve().parent.parent
config = json.loads((root / 'assets/machines/haas/config.json').read_text(encoding='utf-8'))
entities = [entry for entry in config['entities'] if 12 <= int(entry['id'][-3:]) <= 32]
centers = [[(entry['boundsCadMm'][axis] + entry['boundsCadMm'][axis + 3]) / 2 for axis in range(3)] for entry in entities]
center = [sum(value[axis] for value in centers) / len(centers) for axis in range(3)]
rows = []
for entry, point in zip(entities, centers):
    angle = math.degrees(math.atan2(point[2] - center[2], point[1] - center[1]))
    radius = math.hypot(point[1] - center[1], point[2] - center[2])
    rows.append({'id': entry['id'], 'centerCadMm': point, 'angleDeg': angle, 'radiusMm': radius})
radii = [row['radiusMm'] for row in rows]
report = {
    'date': datetime.now(timezone.utc).isoformat(), 'executor': 'Codex',
    'sourceSha256': config['source']['sha256'],
    'method': 'Centres of actual GLB source entity bounds for 21 repeated solids entity-012..032, fitted in the CAD YZ plane.',
    'sourceEntityCount': len(rows), 'axisCad': [1, 0, 0], 'centerCadMm': center,
    'meanRadiusMm': sum(radii) / len(radii), 'radiusSpreadMm': max(radii) - min(radii),
    'sourceAnglePitchDeg': 360 / len(rows), 'rows': rows,
    'limits': ['Repeated source solids give display index geometry, not manufacturer tool capacity.', 'No source transfer arm or exchange station is identified by this fit.']
}
(root / '.codex/tool-magazine-geometry.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({key: value for key, value in report.items() if key != 'rows'}, ensure_ascii=False, indent=2))
