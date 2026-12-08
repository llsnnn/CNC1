# 机床模型集成说明

日期：2026-11-17；执行者：Codex；工作目录：`D:\CNC1`。

## 运行入口

- `machine-models.js` 是唯一模型注册表。每项包含稳定 `id`、显示名称、兼容 `systems`、资源路径、适配器类型和能力说明。
- 当前注册项为 `mill-original`、`turn-original`、`haas-mill`。`mill` 只显示前两项中的铣床模型，`turn` 只显示原车床；模型选择不改变 FANUC 控制器和 NC 解释器。
- 设置页的“机床模型”选择器调用 `window.studio.switchMachineModel(id)`。空闲且资源、状态同步均成功后，选择写入 `bo-cnc-studio-settings-v2.machineModels.mill/turn`。
- 初次启动及旧工作区缺少模型字段时仍选择原模型。加载失败、未知 ID 或不兼容 ID 保留当前实例，并恢复到兼容原模型。

## Haas 资源

- 运行资源：`assets/machines/haas/haas.glb`、`config.json`、`conversion-report.json`。
- 原始输入：`haas/CNC.STEP`；源哈希、转换器版本、实体边界和 49 个节点映射见 `.codex/haas-assets.md`。
- 转换复现：

  ```powershell
  Set-Location -LiteralPath 'D:\CNC1'
  & 'E:\Python3\python.exe' tools/cad_converter/convert_step.py haas/CNC.STEP assets/machines/haas
  ```

- 运行时只读取预转换 GLB，不要求用户安装 SolidWorks、NX 或 OCP。原始 CAD 目录保持只读。

## 坐标和挂点

控制器和刀路使用毫米域 `[X,Y,Z]`；Three.js 显示仍统一乘以既有 `MODEL_SCALE = 2.1`。Haas GLB 保留 CAD 全局毫米坐标，适配器通过 `config.json` 的矩阵一次性变换到场景空间，不重复乘入装配位姿。

- 工作台参考原点：CAD `[2416.195980208405, 775.734358546496, -740.6766110912208]`。
- 几何主轴接口：CAD `[2416.195980208405, 1186.18, -740.6766110912208]`；其场景接口在运行时为 `[0,530,0]`。
- 现有刀具挂点与 Haas 适配器同步；运行检查 `mountGap=0`、`stockTableGap=0`，刀尖相对工件坐标保持 `[0,0,50]` 的初始语义。
- 铣削轴采用现有控制方向：X 正向使显示工作台负向移动，Y 正向使工作台正向移动，Z 正向使主轴箱正向移动。台面、刀具、毛坯、刀路和切削状态由同一 `setPosition`/`sync` 链更新。

## 运动组和状态链

`haas-model.js` 创建静止 CAD 根节点、台面组、主轴箱接口、门组和显示碰撞代理；主轴旋转继续由现有刀具动画驱动，不旋转整个 CAD 头箱。`scene.js` 负责：

1. 预加载/缓存模型实例并在提交前校验当前请求、系统代次和运动锁。
2. 将当前刀位、毛坯尺寸、工作原点、门状态、主轴状态同步到候选实例。
3. 成功后只替换机床根节点；`renderer`、`stock`、`tool`、`path`、去料高度场和程序对象保持原引用。
4. 失败或过期请求释放未提交实例；缓存实例和共享资源按所有权幂等释放。

运动期间（AUTO/MDI 执行、保持待续、REF、JOG/HANDLE 按住或最近手动运动窗口）切换被锁定。切换不会调用 `loadSystem`、复位坐标、清空程序或重建毛坯。

## 如何添加模型

1. 将独立 GLB 和配置放入 `assets/machines/<name>/`，保留源哈希、单位、坐标矩阵、实体映射和验证结果。
2. 在 `machine-models.js` 增加唯一 ID、兼容系统、资源路径和适配器；若是静态原模型，继续使用 `buildMill/buildTurn`，不要改写旧构造函数。
3. 在适配器中实现 `sync(state)`、`validateState(state)`、`setDoorOpen(open)` 和 `dispose()`，只消费统一状态，不重复应用刀补或直径量换算。
4. 为挂点、轴正负号、状态保持、失败回退和重复切换增加本地测试，再运行 `.codex/testing.md` 中的完整回归。

## 已知边界

- `sourceRotor=false`：CAD 没有可验证的独立主轴转子；主轴动画是现有仿真刀具动画。
- `manufacturerTravelVerified=false`：未从源文件确认厂家行程、丝杠、滑鞍或软限位，不能把显示包围盒当作厂家精度或行程认证。
- 干涉代理为台面/主轴箱显示 AABB；不等同于精确机床碰撞检测。
- 原 STEP 的 3 个刀库实体未通过 OCCT 实体有效性检查，但三角网格全部保留；没有自动修复原始资料。

## 换刀联动（2026-11-17）

- `M6` 进入统一状态机：回缩（retract）→刀库分度（index）→交换（exchange）→夹紧（engage）。状态机阻塞后续插补，换刀期间主轴和冷却保持关闭；进给保持冻结状态，继续后只完成一次换刀。
- 原铣床和 Haas 共用同一换刀状态机。Haas 只旋转源 CAD 中有几何证据的 `entity-012…032` 共 21 个重复刀位，分度轴为 CAD X；未虚构交换臂、厂家行程或碰撞认证。
- 交换期间主轴接口按旧刀机械坐标保持，刀具实际挂点与主轴箱同步回缩/夹紧。刀长变化以目标刀尖坐标原子更新，40 mm 长刀验证中主轴接口最大误差 `4.263e-14` 显示单位、挂点间隙为 0。
- 复位或取消在交换前后均按实际 `scene.mountedTool` 归一逻辑刀号；MDI/M6 替换待执行轨迹时保留已加工高度场。
