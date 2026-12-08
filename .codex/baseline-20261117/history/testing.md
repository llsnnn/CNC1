# 切削显示精细化测试记录

日期：2026-11-16；执行者：Codex。

| 验证 | 命令/方式 | 结果 |
| --- | --- | --- |
| JavaScript 语法 | `node --check scene.js app.js tests/ui.cjs` | 通过，退出码0。 |
| NC、程序和运行边界 | `node --test tests/program.test.mjs tests/nc.test.mjs tests/nc-extended.test.mjs tests/runtime-boundary.test.mjs` | 81/81 通过，0失败。 |
| 浏览器功能回归 | `E:\Python3\python.exe desktop.py --browser --port 8766`；`$env:BO_CNC_URL='http://127.0.0.1:8766/'; node tests/ui.cjs` | Chromium 157.0.4341.60，23/23 通过，浏览器错误0；报告在 `data/ui-test-report.json`。 |
| 切削连续性 | UI回归中的2点垂直进给轨迹 | 接触时最大切深0 mm；回放进度1%、5%、10%时分别为0.05、0.25、0.50 mm；单调递增。 |
| 球头刀包络 | 直线下刀至1.5 mm，读取中心与距中心2 mm的网格高度 | 中心切深大于偏置点1.8倍，显示球头圆弧接触包络。 |
| 铣削高度场/缓存 | 默认毛坯与20×20×10 mm合成毛坯 | 两者采样间距不大于0.5 mm；计数和最大深度与全量高度场扫描一致；回放中 Mesh/Geometry 对象身份不变。更大毛坯会按220,000顶点上限自适应放宽采样。 |
| 车削轮廓/缓存 | 车削回放至50%并读取轮廓 | 轴向采样0.5 mm；LatheGeometry 对象复用；切片计数和最大深度与轮廓全量扫描一致。 |
| Python语法 | `E:\Python3\python.exe -m py_compile desktop.py` | 通过，退出码0。 |
| 桌面启动冒烟 | `E:\Python3\python.exe desktop.py --screenshot screenshots\cutting-fidelity-desktop.png --quit-after 18` | 退出码0，截图已生成并检查。 |

未执行CI或远程验证。浏览器UI测试报告包含全套结果；截图 `screenshots/milling-removal.png` 展示既有舱门视角，桌面启动截图位于 `screenshots/cutting-fidelity-desktop.png`。
