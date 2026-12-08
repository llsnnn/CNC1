# 五轴叶轮工作区验证

日期 2026-11-19。执行者 Codex。工作目录 `D:\CNC1`。

- `node --test tests/impeller.test.mjs tests/sinumerik.test.mjs` 通过 18 项，退出码 0。核对了原始 AP238 的哈希、四组现有源刀路、各刀号的几何参数快照和 MPF 编译。
- `node --test tests/program.test.mjs tests/nc.test.mjs tests/nc-extended.test.mjs tests/runtime-boundary.test.mjs tests/tool-change.test.mjs` 通过 86 项，退出码 0。
- `node tests/impeller-workspace.cjs` 退出码 0。覆盖了同名 MPF 替换、会话导出、存储配额异常及五种 T 字格式。
- `node tests/impeller-interface.cjs` 退出码 0。粗加工工作区的源刀路执行到首个明显切入段后累计去除 2,871 mm³。通过表单切换仅联动与三维去料，独立核对输入的 1.25 mm 体素尺寸已生效。
- `E:\Python3\python.exe tests/impeller_qt.py http://127.0.0.1:8806/` 退出码 0。独立 Qt 配置加载完整叶轮工作区 287,765 点，1 mm 体素，初始材料 1,849,936 个体素，WebGL 正常。
- `node tests/ui.cjs` 退出码 0，保留了三轴与车削操作、现有去料和界面控制。
- `node --test tests/sparse-voxel.test.mjs` 通过 5 项，覆盖 box/圆柱毛坯、平底/球/圆角/锥球刀、A/C 姿态、局部脏块、锥球刀末端包围盒和 reset 重放。
- 在 Edge 中使用当前 CAD 枢轴，将 A90/C90 侧向圆角刀的工件坐标转换为实际轴坐标。去料后检查到了连通侧面的空腔，空腔上方、下方、侧壁和后壁指定采样点均保留材料。回退到 0 时 8,000 个体素恢复，重新执行时去除体积和采样点一致。工程核对用例位于 `tests/impeller-simulation.cjs`。
- 重新运行 `tools/postprocess_impeller.py` 后，以 `.codex/voxel-app-baseline` 中的原文件比对四组 MPF。每份只变动两行说明，分别有 287,772（完整）、78,530（粗加工）、55,510（半精加工）和 153,754（精加工）行非注释内容逐字节相同。工作区内的程序字节与各自的 MPF 一致。
- 修正锥球刀包围盒后的完整 Edge 自动回放经过 124 个加工工步到达 M30，退出码 0。最终回放使用 756 个虚拟帧，1 mm 体素累计去除 1,167,326 mm³，保留 682,610 个体素。核对了 2,012 个源刀尖和轴向采样点。试验数据在 `.codex/impeller-simulation-report.json`，画面在 `screenshots/impeller-voxel-complete.png`。
- 在修改锥球刀包围盒前，以 120 段倾斜圆角刀和锥球刀扫掠核对性能，优化前后整个毛坯的占用格哈希及去除体素相同。计时约从 4,061 ms 降至 212 ms，触及的脏块从 305 个降至 141 个。对照数据在 `.codex/sparse-voxel-benchmark.json`。以 `node tests/sparse-voxel.bench.mjs` 复测当前轮廓边界，去除 166,798 个体素，记录在 `.codex/sparse-voxel-current-benchmark.json`。
- 后续修正把锥球刀随锥角增大的末端半径纳入扫掠包围盒；因此当前占用格哈希与修正前历史基线有预期差异，当前边界测试和完整叶轮回放均按修正后的几何执行。

## 2026-11-19 实时性与表面复核

材料由 `SparseVoxelStock` 中的占用体素保存；每次扫掠执行体积差集并按去除体素数计算 mm³。分块表面网格来自暴露体素面并合并平面，Three.js 负责显示。该结果是有真实三维占用的离散实体，不是只移动刀具或贴图变化；1 mm 表面仍会有阶梯。

AMD Radeon D3D11 实播记录于 `.codex/voxel-optimized-v3-report.json`：2,429 帧中帧间隔 p95 12.2 ms、切削 p95 3.1 ms、网格更新 p95 2.1 ms、绘制 p95 5.3 ms；切削材料游标无积压。暂停后完成 2,747 mm³；拖回事件同步 4.7 ms，前跳事件同步 7.1 ms，并在 326.7 ms 内分帧追平 14,580 mm³。完整叶轮最终验收见 `.codex/impeller-simulation-report.json`：287,765 点至 M30，去除 1,167,326 mm³，保留 682,610 体素；A/C 侧切倒扣 420 mm³ 且回退重放一致。

`node --test tests/*.test.mjs` 113/113、`node tests/ui.cjs` 23/23、`node --test tests/sparse-voxel.test.mjs` 9/9，均隔离运行通过。新增网格回归核对孤立体素六面外法线、完整内块跳过和非整块毛坯表面积。当前计算预算足够，未增加 GPU 计算路径；边界精度由 1 mm 体素决定。设置中可选 0.5 mm，预计体素数量约为 8 倍。

## 2026-11-19 严格游标同步实播复核

执行者 Codex。以下数据来自最新的 `.codex/voxel-sync-delivery-report.json`，报告时间 2026-11-19 12:42:51Z；独立 GPU 能力探测见 `.codex/voxel-qt-gpu-capability.json`。

| 检查 | 最新实测 |
|---|---|
| 实体与表面 | 1 mm 稀疏体素占用执行差集。实时切削共 6 个分块发生变化，6 个均被 Three.js 绘制且保持不透明；变化样本显示去除 2,519 个体素。暂停并追平后，去除与显示都为 2,706 个体素，待网格数为 0。 |
| 刀具/材料同步 | 播放期间最大刀尖对显示进度误差 `maxTipErrorMm=0`；待处理切削段峰值为 0，脏分块峰值为 5。 |
| 帧与计算耗时 | 帧间隔 p95 20.9 ms、最大 118 ms；帧内 JS CPU p95 4.7 ms；Three.js render p95 7.0 ms；切削 p95 4.3 ms；网格更新 p95 3.1 ms。 |
| 长任务 | 缓冲记录 6 个 `self/unknown` 长任务，持续 65–1,261 ms；其最长记录结束于 3,842.8 ms，而最大帧间隔出现在 5,872.9–5,990.9 ms。报告没有归因证据，不能据此断言这些长任务或体素切削造成了最大卡顿。 |
| GPU | Qt 6.11.2 / Chromium 140.0.7339.225 可用 WebGL2，渲染器为 AMD Radeon D3D11；WebGPU 接口存在，但默认及高性能适配器请求均无结果。本机 Qt 宿主当前没有可用的 WebGPU 计算适配器。 |

判定：材料状态是真实三维离散占用，显示网格由当前占用体素的暴露表面生成，不是贴图；严格同步检查通过。1 mm 分辨率仍会产生台阶，不等同精确 BREP。典型切削、网格和绘制耗时较低，但最新帧间隔 p95 已超过 16.7 ms，最大 118 ms，卡顿原因仍未确定，因此不能称作所有场景下已经完全实时。当前 Qt 环境无法落地 WebGPU 计算路径；GPU 仍参与 WebGL 绘制。

最终版本的完整叶轮快进验收见 `.codex/impeller-sync-delivery.json`。287,765 点在 18,025 个虚拟帧内执行到 M30，内核和显示均去除 1,167,326 mm³，剩余 682,610 个体素，网格队列清空。A90/C90 侧切形成 420 mm³ 空腔，保留的空腔边界已生成，回退及重放网格签名精确一致。进给和快速移动采用自动验收倍率，真实运行帧耗时见上表。
