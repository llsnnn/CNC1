# 运动学、碰撞与连续检测改造依据

日期：2026-12-07（Asia/Shanghai）；执行者：Codex。状态：本轮读取当前源码形成的接口审计；未运行机床、浏览器或碰撞测试。本文的源码行号是本次快照定位点，后续以函数名和实际文件为准。

## 1. 当前能力边界

| 范围 | 当前实现 | 证据 |
| --- | --- | --- |
| 原有三轴/Haas 刀具—剩余毛坯 | 当前高度场三角片接触，沿路径采样；铣削预测可临时去料后回滚 | `tool-collision.js:26`；`scene.js:2402` |
| 原有车削刀杆/压板—剩余毛坯 | 轴对称分段线性轮廓接触，沿刀尖运动每约 0.25 mm 采样；切削预测使用轮廓副本 | `turn-collision.js:5`；`scene.js:2229` |
| DMU 非切削刀段—剩余毛坯 | 稀疏体素接触候选，按空间及角度位移采样姿态 | `tool-collision.js:67`；`scene.js:2402` |
| 三轴固定刀轴—矩形夹具 | 圆柱刀段和圆角扩张矩形的线性扫掠，返回最早段内接触分数 | `fixture-collision.js:57` |
| 回转刀轴—矩形夹具 | 工件系刀轴的两组 OBB 包络，按姿态采样并膨胀；需要机型回转中心 | `fixture-collision.js:38`；`scene.js:2438` |
| 整机净空 | 原模型 AABB 代理；DMU 挂点/台面距离；不等于精确整机碰撞 | `scene.js:2265,2329`；`dmg75-model.js:163` |
| DMU 静态 CAD 干涉 | 当前姿态 AABB 广相 + 延迟 BVH 三角面/闭合体包含检测，范围仅主轴组对 A 体/C 盘及矩形夹具 | `cad-interference.js:67`；`dmg75-model.js:175,181` |

现有 `toolStockCollision: 'sparse-voxel-swept'` 是能力标识；它不表示任意整机刚体的连续碰撞检测已完成。`machine-models.js:5` 明确把整机代理碰撞与刀具—毛坯碰撞分开。没有将整机 CAD 时间区间检测接入执行循环的当前证据。

## 2. 物理坐标与显示坐标

- 计算域线性量为毫米，角度为度。车削 X 是直径量：`machine-configurations.js:101`；接触计算仅在进入半径域时除以二：`turn-collision.js:6`。不要对共享点再次除以二。
- `kinematics.js:8` 的 frame 为 `{ rotation: number[9], translation: number[3] }`；rotation 为行优先 3×3。`composeFrames(left,right)` 为左乘右；`inverseFrame` 使用正交旋转的转置，不是任意含缩放矩阵的逆。`rotateAroundAxis(point,pivot,axis,degrees)` 使用右手 Rodrigues 旋转。
- `scene.js:1660 world(point)`：铣削映射为 `(2.1 X, workOrigin.y + 2.1 Z, -2.1 Y)`；车削映射为 `(workOrigin.x + 2.1 Z, workOrigin.y, 2.1 X/2)`。`MODEL_SCALE=2.1` 属于显示换算，力/FEM/材料内核保持物理单位。
- DMU 工件正变换 `machineTipFromPartTip(point, rotary={}, stockHeight=30)` 依次绕工件系 C/Z、A/X 及对应支点旋转；逆变换 `partTipFromMachineTip(...)` 反序反角度。`dmg75-kinematics.js:47–65` 中支点高度减毛坯高度，不能脱离 stockHeight 使用。
- `toolDirectionInPart(rotary)` 返回工件物理坐标中的单位刀轴 `[sin A sin C, sin A cos C, cos A]`；`toolAxisFromDmg75` 返回显示轴约定下的刀轴，二者坐标表达不同。物理刀轴向量不要直接复制为 Three.js 向量：`dmg75-kinematics.js:39,68`。
- 显示机构为刀具侧 Y-slide → X-slide → Z-ram → spindle，工件侧 A-body → C-plate → table。`machine-configurations.js:108` 集中配置父子关系、安装 datum、场景分量和正负方向。`dmg75-model.js:136 sync(state)` 消费同一状态，不重新解释 NC。
- `scene.js:1694 setPosition(point,rotary)` 将 stock/path 挂到 `tableFrame.matrixWorld`，刀尖取 adapter `toolTip(state)`。五轴刀路/去料换回工件系使用 `stockPathPoint`、`workLocal`、`toolDirectionInPart`，不要用世界轨迹直接切固定工件。

### 插补与标定

`DMG75_SIMULATION_KINEMATICS`（`dmg75-kinematics.js:148`）提供 `defaultMachineOrigin`、`motionFraction`、`interpolatePose`、正逆刀尖转换、刀轴逆解、`toolDirectionInPart` 等，由 `getMachineKinematics(modelId)`（`machine-models.js:199`）注册查询。解释器、显示、材料去除和碰撞应消费同一适配器。

`interpolateDmg75Pose(first,second,fraction)`（`dmg75-kinematics.js:119`）一般线性插补轴角和刀尖；存在 `workSegment` 时插补工件刀尖再变换到机械域；`vectorInterpolation` 非奇异区使用单位球最短弧，保持 A 正/负分支。不要以任意 endpoint SLERP 替换控制器规定的路径。

`dmg75MotionFraction(point,timeFraction)`（`:113`）区分总段时间 `duration` 与运动时间 `motionSeconds`。未来 CCD 必须覆盖控制器实际参数化运动，包括段中停留，而非把所有段当均匀直线。

当前 A 显示范围 ±110°、C ±360°，`verified:false`；仿真默认 SUPA 基准为台面系 `[0,0,466]` 后减毛坯高度；回转支点 C=`[0,0,0]`、A=`[-15,70,70]`。以上是源码仿真配置，不可宣称 OEM 实机校准：`dmg75-kinematics.js:6–24`。用户提供 X/Y/Z 行程长度 750/650/560 mm 与实际 MCS 上下界是两个概念；`normalizeMachineAxisLimits`（`machine-configurations.js:129`）要求各轴 `{min,max,unit,source}`，不从行程臆造零点。

`validateMachineAxisMotion(points,limits,{machineOrigin,interpolatePose,physicalShift=[0,0,0],initialRotary={},toolChangeLiftMm=0})`（`:156`）检查端点、TCP 回转中途和换刀抬升；回转段按最大轴差约每 1° 采样。因此已有行程验证同样不是所有连续轨迹极值的数学证明。`machineMotionSlices` 每 4096 点分片并保留上片末点。

## 3. 当前碰撞接口契约

### 材料及刀具

`inspectHeightFieldToolStock(surface,tip,components,margin=0)` 返回 `{status:'clear'|'collision'|'unavailable',method,contacts?,reason?}`。`surface` 包含 `nx,ny,cellX,cellY,startX,startY,values,depth`；`tip` 为工件毫米系；刀段为 `{role,lower,upper,radius}`，沿刀轴正向距刀尖毫米。曲面用实际三角片插值，铣穿的零厚度格子不判实体。`margin` 扩大候选区域，但当前三角片最终圆截面测试仍传原 radius（`tool-collision.js:44,57`）；不能仅凭 sweepMargin 字段宣称已证明高度场全过程保守覆盖。

`inspectToolStockContacts({voxelStock,stockMatrixWorld,toolMatrixWorld,workOriginSceneY,components,margin=0})` 检查现有 `isSolidIndex` 体素。姿态矩阵目前是 Three.js 显示坐标，内部转回毫米域。输出 `method:'sparse-voxel-center-sampling'`、`voxelResolutionMm`、`conservativeToleranceMm=sqrt(3)*resolution/2` 和按部件的首个体素候选；contact 包含位置、轴向/径向量、体素支撑距离、膨胀量（`tool-collision.js:77–160`）。这是一套空间离散材料表示下的保守候选，未给出精确 CAD 接触点/法向/真实 TOI。

`MachineScene.inspectNonCuttingToolStockCollision({margin=0}={})`（`scene.js:2383`）在三轴选择高度场、五轴选择稀疏体素；基准未就绪、刀具轮廓不存在时返回 `unavailable`，不能当净空。

### 路径预检查与状态恢复

`MachineScene.inspectNonCuttingToolSweep(first,last,{spatialStepMm,maximumSamples=100000,interpolatePose,cutting=false}={})`（`scene.js:2402`）：

1. `first/last.p` 必须为有限三维点；读取当前材料、刀具非切削 profile、fixture 切削刃 profile。夹具对切削刃、刀杆、刀柄均检查。
2. 默认空间步长为高度场较小 cell/2 或体素 resolution/2。用线性位移、轴角绝对差和工件/夹具到回转中心的半径估计 angularTravel。旋转夹具缺回转中心时返回 `unavailable`；样本超过上限抛错。
3. 每个姿态使用回放 `interpolatePose`；按半采样位移取 margin。三轴固定刀轴夹具的连续结果与毛坯样本候选比较，返回较早候选。
4. 三轴 flat/ball、主轴运转且允许切削时，开启高度场 journal，预测切削后检查刀杆；`finally` 恢复改过的 `surface.values`、journal 和当前/上一姿态。嵌套 journal 被拒绝（`:2454–2510`）。五轴该接口只读取现有体素，不执行本段体素预切削。重写内核时必须保留隔离查询/事务恢复，不能污染真实材料或展示进度。
5. 结果可为 `{status,method,fraction,sampleIndex,sampleCount,collision,reason}`。fraction 是路径参数候选位置；AUTO 当前在段首停机，不在该 fraction 处提交运动。

`MachineScene.inspectTurningToolSweep(first,last,{cutting=true}={})`（`:2229`）检查实际刀杆和压板的圆角盒 profile，距离采用 X/2 与 Z，约 0.25 mm 一采样；可切削时复制轮廓逐步去料再查询，真实轮廓保持不变。`inspectTurningProfileContact` 对轴向线性轮廓与圆角截面检查极值，穿透阈值 0.02 mm（`turn-collision.js:2,23`）；这不是连续运动求根。

### AUTO / MDI 接线

`app.js:552 inspectExecutionSegmentCollision(points,segmentIndex)` 在 `animate` 的每段推进前调用（`:3234`）。MDI 通过 `runMdiBlock` 使用同一 `state.points` 与运行循环（`:1341`）。机床锁定/回参考跳过本检查；缓存键包含材料对象/恢复 revision、刀具部件对象、机型、夹具、dryRun。重写 material revision 时必须使缓存失效；不得以老查询结果覆盖新材料状态。

车削和高度场跨段前先同步已完成段的去料；体素落后于段首时等提交后复核。`collision` 或 `unavailable` 都停止，保存报警和报告；当前停在 `completed` 段首而非最早接触分数（`:3235–3243`）。未来精确 TOI 停止/回滚需重新定义行为和验证。

### 夹具与静态 CAD

`normalizeFixtureBoxes(input=[])` → 毫米工件系 `{center:[x,y,z],size:[sx,sy,sz]}`，再 `prepareFixtureBoxes` 生成 OBB。`inspectFixtureContacts(boxes,tip,direction,components,margin=0)` 以两组相差 45° 的 OBB 收紧圆柱包络；仍是包络候选（`fixture-collision.js:5–54`）。

`inspectLinearFixtureSweep(boxes,start,end,components)`（`:57`）限定固定 +Z 刀轴、轴对齐矩形夹具、圆柱刀段及线性平移；返回圆角矩形入口最早 fraction。不能推广为任意旋转/任意 CAD 的 CCD。

`inspectCadPairs(leftMeshes,rightMeshes)`（`cad-interference.js:67`）输出 `{status:'contact'|'uncertain'|'clear',contacts,uncertain,pairs,candidates,builtTrees}`。静态广相 AABB 分离不构树；窄相 `MeshBVH.intersectsGeometry`；封闭拓扑用多方向射线判断包含；开口/奇异判断保留 uncertain。`dmg75-model.js:181 inspectCadInterference(fixtureMeshes=[])` 是设置面板按钮（`app.js:2603`）触发的静态接口，只覆盖主轴 CAD 对 A/C 台体与夹具；尚未包含全部滑台、刀具、门、刀库、毛坯动态形状及机构允许接触过滤。

## 4. 通向全机床连续 CCD 的实施要求（待开发）

以下为 Agent 后续重写时的工作要求，不是已有 API：

1. 先定义运动区间 `{t0,t1,poseAt(t),materialVersion,geometryVersion}`，统一使用物理坐标和计算时钟。按刚体链取变换；动态材料版本与可变形几何版本分别标识。
2. 建立有依据的全机床 collision pair 表：机床自碰撞、刀具/刀柄—机床/夹具/毛坯、运动台体—主轴等；登记预期装配接触和不参与实体检测的显示对象。缺 CAD/缺标定不得填充虚假几何。
3. 用保守 swept AABB/OBB 广相与距离界，之后复用经过验证的成熟 CCD 库或求解方法。FCL 等是候选，必须先确认版本对所选几何和运动类型的支持；不能假定线性/旋转插补与本机 TCP 路径一致。
4. 窄相输出 TOI 区间 `[tLower,tUpper]`、空间/时间容差、接触对象及点法向、算法状态；无收敛/开口网格/缺几何应输出 uncertainty。旋转极值、长刀杆偏心、中途薄夹具、接触后分离都要覆盖。
5. 任意相邻离散姿态均净空不能证明中途净空；swept 标识、包络膨胀及样本加密也不能独立证明全机床 CCD 已达标。要求漏检/误报和 TOI 误差相对于独立参考可测。
6. CCD 查询应只读或使用隔离 material transaction；提交材料时校验版本，超时/取消/RESET 后旧查询不能修改运行状态。材料去除、碰撞、力计算共享同一刀具—材料 engagement/运动区间，避免各自使用不同采样轨迹。

## 5. 已有验证入口与扩展验收

本轮只核对文件和断言，没有重新执行以下测试；未来改对应模块时按真实环境本地运行并保存新报告。

| 测试 | 当前覆盖 |
| --- | --- |
| `tests/machine-definition.test.mjs` | 四机型配置、车削直径、父子链、方向 datum、行程/显示范围/仿真基准状态区分 |
| `tests/machine-axis-limits.test.mjs` | MCS 单位/来源、实际刀长、换刀抬升、TCP 中途越界与 4096 点边界 |
| `tests/tool-collision.test.mjs` | 高度场三角片、已铣穿区域、体素候选、角部邻近、基准不可用、缺回转中心、预测后材料恢复 |
| `tests/fixture-collision.test.mjs` | 刀刃/刀杆/刀柄包含、转轴、固定刀轴长段薄夹具、圆角首次接触 |
| `tests/turn-collision.test.mjs` | 相切/端面接触、圆角包络、已车细材料 |
| `tests/cad-interference.test.mjs` | 静态 AABB 分离、BVH 复用、包含、开口体 uncertain |
| `tests/five-axis-transforms.cjs` | A/C 与 TCP 轨迹、实体去料、画面计数、workspace 恢复、倾斜平面取消 |
| `tests/tool-collision-browser.cjs` / `fixture-collision-browser.cjs` / `turn-collision-browser.cjs` | 实际 AUTO/MDI 候选报警、段首停机、材料与姿态恢复、RESET |
| `tests/cad-interference-browser.cjs` | DMU 静态设置检查和倾斜台体实际三角面接触；不验全机床连续区间 |

建议新增验收数据：有解析解的高速薄板穿越、纯旋转长刀杆、TCP 非直线中途接触、多碰撞对象首次时刻排序、初始重叠/相切、取消与材料恢复版本、路径分片边界、欠精度和超时。分别测漏检率、误报率、TOI 区间宽度、最小间隙误差、单查询/整区间 P50/P95/P99 和确定性；不以 FPS 或静态截图替代连续检测正确性。
