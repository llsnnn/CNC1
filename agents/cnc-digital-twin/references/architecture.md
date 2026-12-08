# 整套程序的架构、开发逻辑和修改路由

日期：2026-12-07；执行者：Codex。下列“当前实现”依据现场源码；历史验证和未来设计另行标记。行号与 [源码索引](../source-manifest.json) 对应。

## 1. 产品与工程基线

当前程序是独立的 BO CNC Studio：原生 ES modules 前端、Three.js 几何/渲染、PySide6 QtWebEngine 桌面壳、本机 HTTP 服务和可选 CUDA 扫掠。不是原软件的恢复版 C++ 工程。`package.json` 没有构建或测试 scripts，勿默认 `npm test`、Vite 或 React 已存在。

当前依赖：`three@0.180.0`、`three-mesh-bvh@0.9.18`、`expr-eval-fork@3.0.3`、`lucide@0.468.0`，桌面 `PySide6==6.11.2`，可选 CUDA `cupy-cuda12x==13.4.1`。版本登记不等于当前机器已完整安装；运行前核实。

## 2. 模块职责

| 层次 | 文件/入口 | 当前职责与开发重点 |
| --- | --- | --- |
| 桌面及服务 | `desktop.py` 的 `QuietHandler`、`StudioHTTPServer`、`StudioWindow`、`main` | 托管资源、QtWebEngine、下载保存、持久化 profile、CUDA 请求。后续原生计算可扩展服务边界，但不能把 UI HTTP 服务当作已有实机通信层。 |
| 页面及操作状态 | `index.html`、`styles.css`、`app.js` | 模式、程序、刀具/偏置、加工状态、编译、时钟、运行碰撞和工作区。中央状态 `state` 是当前共享来源，不能新建一套与 CNC 脱节的数字孪生演示状态。 |
| SINUMERIK HMI | `operate-panel.js`、`operate-machine.js`、`operate-data.js`、`operate-keys.js`、`operate.css` | Operate 屏幕/OP输入/MCP、数据编辑及键盘、方式和引导；通过 app 提供的动作驱动现有状态。材料重写通常不应修改这些模块。 |
| NC 方言 | `nc.js`、`program.js`、`sinumerik.js`、`sinumerik-syntax.js`、`sinumerik-cycles.js`、`sinumerik-capabilities.js`、`nc-encoding.js` | FANUC 铣/车与 SINUMERIK 五轴子集；输出运动点、块事件、模态和诊断；保留源行。输入编码和解析语义分开处理。 |
| 配置与运动学 | `machine-models.js`、`machine-configurations.js`、`kinematics.js`、`dmg75-kinematics.js` | 模型身份、兼容系统、能力/来源、轴定义/行程/限位、工件和刀具坐标变换。行程长度、显示范围和实机软限位不是同一参数。 |
| 机床显示 | `scene.js` 的 `MachineScene`、`haas-model.js`、`dmg75-model.js` | 旧程序化模型、CAD 加载/动作、刀具挂接、材料显示、灯光/冷却/切屑；当前同时承担部分计算，应在后续重构中逐步提取计算边界。 |
| 毛坯与刀具 | `custom-stock.js`、`impeller-stock.js`、`mill-cutter.js` | STL/预成形网格、体素初始占用、刀具有效刃部和装配包络。导入封闭三角网格不等于具有实体 B-Rep 或已标定的真实夹具。 |
| 材料内核 | `scene.js` 高度场/车削轮廓、`sparse-voxel.js` | 材料事实、扫掠去料、局部派生网格、统计及快照。新内核应首先接此层，具体见材料去除文档。 |
| 可选 GPU | `voxel-gpu.js` → `desktop.py` → `voxel_gpu.py` → `voxel_sweep.cu` | 刀具覆盖掩码计算；CPU 提交与材料求差。网络取消不等于 CUDA 中断，协议当前无材料版本号。 |
| 碰撞 | `tool-collision.js`、`fixture-collision.js`、`turn-collision.js`、`cad-interference.js`、`scene.js` | 不同材料/部件的专用检查；范围和连续性不同。整机 CAD 静态检查不能等同 AUTO 已做全机连续碰撞。 |
| 数据及资产 | `assets/`、`demo/`、`data/`、`haas/`、`dmg75/`、`tools/` | 转换资源、演示、持久化、原始 CAD、离线提取/转换工具。保留原始 CAD，不重写扩展名冒充转换；离线工具不自动成为运行依赖。 |
| 验证及开发记录 | `tests/`、`.codex/`、`verification.md` | Node 单元、浏览器、Qt、几何和性能专项；历史记录必须按日期和配置理解。 |

## 3. 主执行链

```mermaid
flowchart TD
  A[NC文件 / 工作区 / MDA输入] --> B[编码读取与方言编译]
  B --> C[points + blocks + modal + diagnostics]
  C --> D[app 执行时钟和段游标]
  D --> E[段碰撞预检与块事件 / 换刀]
  E --> F[工件局部刀具位姿]
  F --> G[材料去除与占用提交]
  G --> H[局部网格发布]
  H --> I[可视刀尖 / 坐标 / 状态同步]
  G --> J[工作区加工断点]
  F --> K[未来: 切前啮合和载荷]
  K --> L[未来: 变形预测与测量残差]
  L --> M[未来: 影子补偿 / 已授权设备接口]
```

这是职责图，不是所有模块已异步解耦的类图。特别未来链 K–M 尚未实现。

当前具体接线：`app.js:3041 applyFile` 设置程序；`app.js:408 compile` 按 `system` 分派；五轴长程序 `app.js:718 prepareLongSiemensProgram` 使用可取消异步解释器。结果形成点列后，`app.js:498 applyExecutionState` 执行块事件及主轴/冷却/换刀，`app.js:3215 animate` 按有效段持续时间推进。每段调用运行碰撞检查；`app.js:1734 updateCoordinates` 同步材料与显示。细节必须结合调用位置确认，不能以图的箭头推断材料和碰撞事务顺序。

## 4. 状态分工及容易误改的地方

- `state.controllerData`、`state.modal`：控制器刀具/偏置/宏及模态。不是有限元材料数据库；现有 `material` 名称不足以提供力学参数。
- `state.points`、`state.blocks`：编译轨迹和源代码块事件。重新编译会改变对象身份，异步任务必须失效。单段按 NC 块停止，不按细分点停止。
- `state.progress`、材料 `cutProgress`、`displayedProgress`：执行请求、占用提交、派生显示分别推进，不能合成一个百分数后抹掉滞后。
- `state.elapsed`：当前有效回放累计时间，受倍率和调度影响；不是实机测得的轴时钟，也不是未倍率化的程序名义时间。后续物理计算须明确采用哪种时轴。
- `scene`：机床显示和当前材料对象。显示缩放、视觉主轴、冷却/切屑/音频用于交互反馈，不是热/切屑/力学求解。
- `settings`、`controllerStore`、`sessionPrograms`：设置、按系统刀具/偏置等持久化、大程序会话存储。重构不可清空后再假装兼容。
- `modelAdapter`：Haas/DMU CAD 动作及检查能力；`machineKinematics` 是运动学契约。两者不能由同一个 Three.js 世界矩阵隐式替代。

## 5. 推荐的重写边界与阶段依赖（拟议）

按材料事实 → 几何查询/啮合与碰撞 → 载荷 → 变形 → 测量残差/补偿推进。碰撞和力均消费切前材料，但刀刃正常切入和非切削组件干涉必须分别定义。变形反馈会改变几何和啮合，需要在声明的时间步内迭代或给出近似/延迟；不能对同一段用切后几何求力再反过来声称切前预测准确。

第一阶段保留 UI/NC/CAD，把内核的输入、材料版本、结果提交和快照从渲染刷新中识别出来。第二阶段按精度预算选择体素、dexel、SDF/混合层次或成熟几何库，先用独立几何基准比较；不要一开始重写所有数据结构。第三阶段补连续距离/碰撞和啮合查询。之后依据实际数据标定力、柔度/ROM 和热模型，最后接入测量与补偿。详见预测平台路线。

## 6. 修改任务路由

| 需求 | 先查 | 最低验证范围 |
| --- | --- | --- |
| NC 报不支持/刀路错误 | 对应解释器、语法/能力清单、源行及手册 | 方言单测 + 程序导入/运行；避免仅删指令使程序“通过” |
| 换刀、偏置和刀尖错位 | app 块事件/刀具几何、scene 换刀、运动学 | 不同刀长/刀沿、保持/复位/恢复、刀尖坐标与材料一致 |
| 去料速度或精度 | voxelSegments、SparseVoxelStock、GPU、局部网格 | 几何精度 + CPU/GPU + 生命周期 + 实际显示同步 |
| 碰撞漏报/误报 | 对应表示/部件检查、段预检缓存与材料版本 | 独立几何接触、先后顺序、预测回滚、不确定及恢复 |
| 工作区恢复 | export/applyWorkspace、快照预校验、异步取消 | 磁盘实际文件、签名/版本异常、旧结果不回写、刀具/游标/材料一致 |
| 力/变形/补偿 | 当前并无完整求解链；先读预测平台路线 | 数据来源、单位/坐标/时间、离线基准、标定/独立验证、延迟 |

## 7. 依据边界

SINUMERIK `G641 ADIS` 已在当前源码处理为距离受限的折线近似，限制见 `sinumerik-capabilities.js:20` 与 `.codex/840d-semantic-coverage.md`；不能沿用早期“ADIS 不支持”作为现状，也不能宣称等价于 NCK 圆滑/速度前瞻。同理，一项问题曾经修复不表示新内核无需再验证相关行为。

机床轴校准、碰撞能力、材料精度、历史性能与手册索引见 [依据与验收](evidence-and-validation.md)。
