# 方法依据、证据分层与本地验收

日期：2026-12-07；执行者：Codex。本文登记可复用验证入口及依据，不代表本轮运行业务测试。当前 Agent 包的实际核验见 `.codex/agent-20261207/testing.md`。

## 1. 依据怎么用

| 问题 | 依据 | 能证明什么 / 不能证明什么 |
| --- | --- | --- |
| 当前程序在哪里处理某行为 | 本次 [源码哈希及符号索引](../source-manifest.json)、实际活动源码 | 可定位实现与版本；代码存在不能代替运行测试，行号变化后按符号复核。 |
| NC 指令、坐标、停留、刀补 | 根目录 `SINUMERIK_840D_sl_828D基础部分_编程手册.pdf`，03/2010，6FC5398-1BP20-1RA0；`.codex/840d-semantic-coverage.md` | 语义依据和项目支持子集；不是 OEM PLC、实机动态或完整 NCK 等价证明。 |
| G641 ADIS 近似边界 | 上述手册 §3.11.2，印刷页 295–297；`sinumerik.js` 与 `sinumerik-capabilities.js` | 当前受距离约束的折线过渡近似，不含真实 NCK 圆滑形状、ADISPOS 及伺服周期。 |
| G4 暂停/主轴同步 | 手册印刷页 430–431，PDF 页序加 2；当前解释器/执行倍率分支 | F 秒/S 转数形式及项目时钟；转速实际波动需实机数据，仿真设定不能代替。 |
| Operate 页面与按钮关系 | `.codex/operate-reference.md`、`.codex/operate-manual-check.md`、本机帮助提取 `.codex/operate-chm/` | 通用 OP/MCP/HMI 关系；虚拟旋钮范围、键盘增强和附图不能证明 DMU OEM 接线。 |
| 原始装配、轴与挂点 | `tools/cad_converter/dmu75-nx.md`、`assets/machines/dmg75/assembly.json`、Haas 资源配置及 `.codex/machine-model-integration.md` | 几何来源与显示校准；CAD 外形/装配不直接提供刚度、软限位、真实零点和补偿参数。 |
| DMU 行程长度 | 用户给定 XYZ 750/650/560 mm；`machine-configurations.js` 来源字段；[制造商第二代产品页](https://en.dmgmori.com/products/machines/milling/5-axis-milling/monoblock/dmu-75-monoblock-2nd) | 只作为有来源的长度登记；不推断本机代次、MCS 正负界、刀库选件、A/C 软限位。链接为既有记录，本轮未联网复核。 |
| 去料几何精度 | `tests/material-precision.test.mjs`、`tests/material_precision_ocp.py`、`.codex/材料精度报告.md` | 独立解析/离线实体对照及特定直槽误差；不能外推任意五轴、薄壁及力学精度。 |
| 碰撞覆盖及缺口 | 当前碰撞源码、`.codex/complete-simulator-gap-report.md`、`.codex/resume-collision-verification.md` | 可复核覆盖与历史用例；静态 CAD 检测或采样候选不证明全机连续 CCD。 |
| 力/变形/补偿理论与工具 | [预测平台路线](predictive-platform.md) 方法和官方来源 | 建模与选型入口；系数、约束、热参数、设备通道仍需标定/现场核验。 |

引用手册必须注明版本、章节、印刷页和 PDF 页序区别。引用工具时记录具体版本/许可和实际验证，不用“官方库”三个字代替适用条件调查。

## 2. 历史结果的使用限制

`.codex/材料精度报告.md` 记载 2026-11-23 的四种刀具固定 +Z 直槽，毛坯 20×12×6 mm、半径 2 mm、深度 3 mm、X 方向长 10 mm。0.25 mm 档该样例最大体积误差 2.154%，抽查剖面边缘误差 0.106 mm。它们是**历史特定样例**，本轮不重跑，不能说当前所有加工都达到该误差。

旧碰撞报告中的 70 对 CAD、热/冷 BVH 耗时以及旧 Node/UI 通过数同样属于当时配置，不能直接填入新平台的验收表。任何性能比较先固定硬件、输入、精度和计时范围，再记录本轮原始输出。

## 3. 按修改范围选择本地测试

无前端构建流程；在 `D:\CNC1` 执行。以下是未来实施时可用的命令示例，**不是本轮执行记录**。

```powershell
Set-Location -LiteralPath 'D:\CNC1'
node --check app.js
node --check scene.js
node --test tests/sparse-voxel.test.mjs tests/material-precision.test.mjs tests/voxel-cuda.test.mjs
node --test tests/tool-collision.test.mjs tests/fixture-collision.test.mjs tests/turn-collision.test.mjs tests/cad-interference.test.mjs
node --test tests/machine-definition.test.mjs tests/machine-axis-limits.test.mjs tests/sinumerik-machine-profile.test.mjs
```

完整 Node 套件使用既有测试框架；PowerShell 显式枚举路径，避免 shell 通配符差异：

```powershell
$testFiles = @(Get-ChildItem -LiteralPath '.\tests' -Filter '*.test.mjs' -File | ForEach-Object FullName)
node --test --test-concurrency=1 @testFiles
```

需要 OCCT 独立对照时，先核实本机 Python、OCP 路径及 `tests/material_precision_ocp.py` 的导入逻辑，再设置 `BO_CNC_OCP_PYTHON`。未配置时条件跳过必须单列，不能视为解析与 OCCT 都通过。

浏览器/Qt/CUDA 验证先读对应测试脚本的地址、浏览器依赖和 profile 策略。`desktop.py --browser --port <可用端口>` 是实际服务；`BO_CNC_URL` 指向本轮实际启动的服务。不要把旧 `data/server.json` 当进程存活证据，不停止不属于本轮的服务。Qt 使用隔离 profile/数据目录；不清理用户存储。现有脚本如 `tests/voxel-lifecycle.cjs`、`tests/voxel-realtime.cjs`、`tests/five-axis-transforms.cjs` 和 `tests/voxel_cuda_qt.py` 分别覆盖生命周期、显示同步、坐标与桌面路径。

单纯文档/Agent 变更不需要运行 GPU 或完整机床回归；执行文档结构、路径/符号、编码、快照一致性和任务试读验证即可。修改运行行为后必须运行对应业务验证。

## 4. 新平台验收矩阵（拟议）

| 能力/条件 | 独立参照与测试 | 至少保存的结果 |
| --- | --- | --- |
| 几何去料 | 闭式槽/平面/球面，离线实体布尔，旋转长刃、倒扣、薄壁、闭合 STL | 体积、对称/单向表面距离、最大/分位误差、拓扑、漏切/过切、分辨率/时间步收敛 |
| 计算一致性 | 同路径分片/批次、CPU/GPU、重复段、重放/恢复 | 材料哈希或跨表示误差、计数、进度、确定性、取消后结果丢弃、异常回退 |
| 连续碰撞 | 高速薄物穿越、纯旋转、TCP 曲线、相切/重叠、多对象首碰、开口 CAD | 覆盖部件对、假阴/假阳、最小间距、TOI 区间/误差、无法判断原因、端到端延迟 |
| 力与啮合 | 可复算理想切厚、单齿基准、独立测力数据 | 齿相位、各向力/力矩、平均/峰值/幅频/相位误差、标定域、置信区间 |
| 结构和热 | 梁/板解析、FEM 收敛、已知载荷/热/模态及独立加工后测量 | 位移、温度、表面法向误差、载荷/热流映射、ROM 误差、去料后刚度/边界更新 |
| 补偿 | 带时钟记录、已知误差注入、乱序/丢包、模型失配、限幅/拒绝/回读 | 预测/测量/目标分离、提案/施加值、延迟与有效期、误差改善、稳定性、模式及授权范围 |
| 性能 | 固定工况/精度/硬件，多次冷/热运行，长程序 | R=T物理/T墙钟、阶段及端到端成本、P50/P95/P99/最大值、RAM/VRAM、积压和截止违约 |

阈值应在实现前由目标精度、工况和测量分辨率确定，写入本轮验收合同；没有数据就标待定并说明如何取得。零误差只可对明确的解析/离散基准声称，不能对所有实机工况作保证。

## 5. 每轮报告模板

```text
日期/执行者/任务/当前源文件哈希：
修改目标、范围与实际能力状态：
输入：NC/毛坯/刀具/材料/机型/标定/精度/时间步及数据哈希
环境：CPU/GPU/RAM/软件版本、服务/profile与模式
命令与原始输出：真实命令、退出码、通过/失败/跳过及原因
正确性：独立参照、误差指标、事务/取消/恢复/异常行为
性能：计时范围、物理时长定义、分布、阶段耗时和端到端耗时
结论：通过的具体范围、尚未通过/未覆盖项、下一阶段依赖
```

结果写项目 `.codex`、`verification.md` 和本轮审查报告，注明日期及 Codex。生成漂亮画面、读取到 JSON 或进程退出 0，都不能单独作为物理正确性证据。
