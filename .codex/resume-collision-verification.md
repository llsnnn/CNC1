# 夹具、车床与 DMU 75 干涉复验

日期：2026-11-23（Asia/Shanghai）。执行者：Codex。目录：`D:\CNC1`。

沿用已运行的本地服务 `http://127.0.0.1:8914/`。运行前以 HTTP 返回的 `turn-collision.js` 与工作目录文件逐字节 SHA-256 核对一致。Edge 在独立测试上下文中运行，各浏览器套件依次执行。

| 本次命令 | 实测结果 | 原始记录 |
| --- | --- | --- |
| `node --test tests/turn-collision.test.mjs tests/fixture-collision.test.mjs tests/cad-interference.test.mjs` | 11 通过，0 失败，0 跳过，退出 0 | `resume-collision-node.tap` |
| `node tests/turn-collision-browser.cjs` | 原车床 AUTO 完成，去料 157 个轮廓顶点，最小直径 42 mm。MDI 第 1 行在段内 62.385% 检出刀杆穿入 0.221 mm，实际刀位、工件轮廓保持，RESET 可解除启动锁定，退出 0 | `resume-turn-collision-browser.log` |
| `node tests/mill-fixture-browser.cjs` | 解析圆柱扫掠接线后重跑，原铣床 AUTO、Haas MDI 均在第 1 行报夹具 1 接触，报警段去料 0。避开夹具的程序去料 412 个顶点，退出 0 | `resume-mill-fixture-browser.log` |
| `node tests/fixture-collision-browser.cjs` | 配置夹具可随 A/C 转动，在五轴体素模式及仅刀路模式均能定位夹具，碰撞断点重开可恢复，退出 0 | `resume-fixture-collision-browser.log` |
| `node tests/cad-interference-browser.cjs` | 默认姿态检查主轴侧与转台侧共 70 对部件，另加的夹具触及 occ-140-0。五个指定姿态中两个检出实际 CAD 三角面接触，退出 0 | `resume-cad-interference-browser.log` |
| `node tests/mill-assembly-browser.cjs` | 独立刀柄/刀杆尺寸登记、刀沿 D2 的显示及断点恢复、恢复仿真默认均通过，退出 0 | `resume-mill-assembly-browser.log` |

上述文件位于项目 `.codex`。浏览器进程的测试指向由 `BO_CNC_URL` 指定。

原三轴八边形包络曾将半径 10 mm 的刀杆与矩形夹具角部 0.427847 mm 的净空报告为碰撞。修正后，固定刀轴用刀段圆截面、矩形夹具及 Z 向重叠区间解析求首次接触。单元测试包括净空、初次触碰、相切、长段中途薄夹具和高度错开。另按固定种子 574833 生成 50,000 个线段，对照 Z 区间内数值最小距离与二分法，双方均检出 3,621 个接触，首次接触的段比例最大差为 6.67×10⁻¹⁶，见 `resume-mill-fixture-numeric.log`。

精度边界：三轴球头、锥台仍取轴向分段包络。五轴刀具/夹具采用保守姿态采样，车床按已有回转轮廓采样。DMU 75 的 CAD 按钮覆盖选定部件及夹具的当前姿态，两套静态结果不足以证明连续运动过程中整机的全部净空。

## 三轴刀杆、刀柄与剩余工件

原有三轴铣床及 Haas 的「工作台设置 → 检查当前刀杆、刀柄与剩余毛坯」读取实际装配刀尖与加工高度场。计算使用与可视毛坯一致的三角片、圆柱截弦行和工件偏移，检查刀具各个非切削段与仍有实体厚度的区域。移动刀轴或继续切削后可以重新检查。范围为当前姿态，三轴连续切削中的刀杆与毛坯尚未实现自动停机。

- `node --test tests/tool-collision.test.mjs` 共 7 项通过，退出 0。包含斜坡三角片内的小刀、相切、零厚度已铣穿区域和既有五轴体素行为。日志在 `resume-heightfield-test.tap`。
- `node tests/mill-stock-clearance-browser.cjs` 退出 0。两种机型分别验证 7 个面板结果。偏心方坯中心为 (50,25) mm，刀杆和刀柄深入实体时显示相应部件与接触位置。手动切槽后两台各去除 1,239 个高度场顶点，回到先前姿态时槽内无重叠，横移 8 mm 到槽旁再次检出刀杆。直径 40 mm 圆坯在 (19,19) mm 处有净空，在 (19,0) mm 处检出刀杆。最终页面错误 0。首次测试因准备切槽时没有启用主轴而被“实际去料大于零”的断言拦下，补上主轴状态后重新执行。完整面板输出在 `mill-stock-clearance-browser-report.json`。
