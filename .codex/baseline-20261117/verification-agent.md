# 2026-11-17 本轮接入前基线

执行者：Codex `/root/verification`。工作目录：`D:\CNC1`。时间：2026-11-17（Asia/Shanghai）。

## 环境与迁移证据

- 源代码基线来自 `D:\数控仿真系统`，由根代理在本轮通过 `.codex\bootstrap-baseline.ps1` 迁入；目标已有文件不会被覆盖，源文件快照和 SHA-256 清单在 `manifest.json`。
- Node `v22.19.0`，Python `3.10.11`，Three.js `0.180.0`，Playwright 使用本机 Codex runtime 的既有依赖。
- `D:\CNC1` 没有 Git 元数据；未执行远程操作。
- 浏览器临时服务：`E:\Python3\python.exe desktop.py --browser --port 8766`，PID `42128`，启动记录 `data\server.json`，输出 `server.out.log`，错误输出为空。服务仅用于本轮本地浏览器测试。

## 语法与单元基线（模型接入前）

执行命令及退出码已保存至 `node-baseline.log`：

| 命令 | 结果 |
| --- | --- |
| `node --check app.js` | 0 |
| `node --check nc.js` | 0 |
| `node --check program.js` | 0 |
| `node --check scene.js` | 0 |
| `node --check tests/ui.cjs` | 0 |
| `node --test tests/program.test.mjs tests/nc.test.mjs tests/nc-extended.test.mjs tests/runtime-boundary.test.mjs` | 81/81，0失败，退出码0 |
| `E:\Python3\python.exe -m py_compile desktop.py` | 0 |

活动源码 SHA-256（接入前）：

| 文件 | SHA-256 |
| --- | --- |
| `scene.js` | `C4E5D818D6F9FD846C88FD02926B4D8F944C7E6A374AAE372A9F0B6E861CC8F7` |
| `app.js` | `9784B040449A5E7C420328B922CDB342542CD724536D0E971BA2B84CBC844BFA` |
| `index.html` | `CF2A1EFB0C0D9FFC0D9C4BF1D1769B3AF035D24F7386572F1940C558CE6F8804` |
| `styles.css` | `06EA32818F29CA7791848B7EE1622AB4B6D9B6FFBD385D9CC7DD937F0C282225` |

## 浏览器 UI 基线

命令：`$env:BO_CNC_URL='http://127.0.0.1:8766/'; node tests/ui.cjs`。结果：**23/23 PASS，浏览器控制台错误 0，退出码 0**。原始输出在 `ui-baseline.log`；页面报告由既有测试写入 `data\ui-test-report.json`。该测试覆盖原有程序化铣床装配、刀具挂接、铣削/车削去料、系统切换、视图/线框/门/测距、CNC 操作、导入导出、持久化和多分辨率布局。

## 原有模型几何与行为签名

捕获脚本：`capture-models.cjs`；命令：`node .codex\baseline-20261117\capture-models.cjs`。视口为 1600×1000，页面错误 0；截图和 JSON 均由浏览器实时读取：

- 原三轴铣床：`machineMeshes=161`，`totalVertices=81715`，毛坯 `[120,100,30]`，当前刀尖 `[0,0,50]`，主轴挂点 `[0,587,0]`，刀具 `[0,196,0]`；`toolMountGap=0`、`spindleRoofClearance=105`、`stockTableGap≈0`、`spindle/stock/table` 干涉列表为空。
- 原两轴车床：`machineMeshes=77`，`totalVertices=72259`，毛坯 `[80,160]`，当前刀尖 `[100,0,100]`，卡盘 `[0,62,0]`，刀塔 `[310,62,105]`；`toolMountedToTurret=true`、`toolTipError=0`、`toolLocalMountError=0`、刀塔/毛坯干涉列表为空。
- `scene.modelId` 在接入前为 `null`；这代表旧模型默认路径，不能作为新模型标识。

证据：`model-signatures.json`、`baseline-mill.png`、`baseline-turn.png`。

## 运行边界

本报告只记录模型接入前证据；切换实现后的回归需使用独立报告重新记录。未清理 `data\web-storage`，未修改 `haas` 原始 CAD；测试服务应在最终验证后由根代理按 PID 42128 关闭。

## 追加基线动态回归

在根代理保留旧 `buildMill`/`buildTurn` 的场景接线阶段，复用同一 PID 42128 服务重新执行：

- `BO_CNC_URL=http://127.0.0.1:8766/ node tests/teaching.cjs`：16/16 PASS，页面无脚本错误；测试报告 `data\teaching-verification.json`。
- `BO_CNC_URL=http://127.0.0.1:8766/ node tests/live-machining.cjs`：9/9 PASS，退出码0；输出 `live-baseline.log`，报告 `data\live-machining-report.json`。

该追加回归发生在 `scene.js` 增加模型注册/切换 API 后、`app.js` 模型选择 UI 接线前；因此它只证明旧模型和既有控制链仍可运行，模型选择闭环要在最终代码上重跑。

## 接线阶段复核

在 `app.js`、设置抽屉和模型控制字段接线后继续使用 PID 42128：

- `node --check app.js`、`node --check scene.js`：退出码0；`node --test ...`：81/81，退出码0；详细输出 `syntax-after-model.log`、`nc-after-model.log`。
- `node tests/ui.cjs`：23/23 PASS，控制台错误0；本地报告 `data\ui-test-report.json`。
- `node tests/teaching.cjs`：16/16 PASS，退出码0；输出 `teaching-after-model.log`。
- `node tests/live-machining.cjs`：9/9 PASS，退出码0；输出 `live-after-model.log`。
- UI 代理独立浏览器模型锁定烟测：8/8 PASS，报告 `data\ui-model-smoke-report.json`；覆盖真实 JOG 延迟、AUTO 保持、MDI 保持期间禁切及复位后可切。

`E:\Python3\python.exe desktop.py --quit-after 5`：桌面短启动退出码0，stderr为空；输出 `desktop-after-model.log`。

这些结果证明旧模型、控制器语义、切削与新增忙态锁在接线阶段没有回归。Haas 真实资源切换仍待 CAD 资源和 `haas-model.js` 进入后执行 `tests\machine-models.cjs`。

## Haas 运行时控制回归

`tests\live-machining.cjs` 新增可选环境变量 `BO_CNC_MODEL`，未设置时保持既有路径；设置后在控制链启动并完成加载后先切换指定模型，并把模型接口证据写入同一报告。实际命令：

```powershell
$env:BO_CNC_URL='http://127.0.0.1:8766/'
$env:BO_CNC_MODEL='haas-mill'
node tests/live-machining.cjs
```

结果：**10/10 PASS，页面错误0，退出码0**（模型切换 + 原有9项实时控制/切削/声音/窄屏）。`data\live-machining-report.json` 的 Haas 证据为 `sourceRotor=false`、`manufacturerTravelVerified=false`、`calibration=geometry-reference`，接口位置 `[0,530,0]`，手动切削 `removedVertices=484`、`maxDepthMm=1.257`、`surfaceCellMm=0.4`。

根代理在补充 `validateModelMotion` 后于 11:38 再次执行同一命令，仍为 **10/10 PASS、页面错误0**；报告已刷新。

## 性能观测

脚本 `.codex\haas-performance.cjs` 在同一服务和 1600×1000 视口记录：Edge headless Chromium + SwiftShader 软件渲染；初次页面载入 2896 ms，首次 Haas 切换 48 ms。Haas 稳定帧样本平均 11.349 ms，p95 6.1 ms，最大 640.9 ms（存在单次调度长帧，不能当作持续帧时间）；初始 GPU 几何/纹理/绘制调用为 176/3/352，首次切换后为 257/3/96，预热后重复切换20次末值保持 257/3/96，各次切换 0–7 ms。原始记录：`.codex\haas-performance.json`。
