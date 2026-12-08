# SINUMERIK 840D sl / DMU 75 monoBLOCK 集成架构审查

日期：2026-11-17；执行者：Codex；工作目录：`D:\CNC1`。本文件是基于当前源码的只读架构审查，不表示已经实现五轴功能，也不替代对 `dmg75` 资产和 SinuTrain 可执行文件的独立取证。

## 结论

当前工程不能只把 Haas 模型名称换成 DMU 75 并增加 A/B 轴显示。项目把“加工系统”“控制器语法”“机床运动学”部分合并在 `mill/turn` 两个分支中；NC 解释器只输出三维刀尖点，场景也只驱动三线性轴。要正确联动，应先建立独立的 SINUMERIK 控制器 profile、五轴刀尖/姿态轨迹表示和 DMU 75 运动学适配器，再接入 UI 与加工/验证链。

## 已有架构与可复用模式

1. **NC 编译边界**：`program.js` 是 `nc.js` 的导出门面，`linearPreview()` 调用 `interpretProgram()`；后者将程序编译成 `{ points, blocks, modal, data }`。`points[].p` 是三维刀尖点，`machine` 是三维机械量，块级 `events` 供 `app.js` 执行。该契约没有刀轴方向、旋转轴角、姿态/刀具中心点模式或多轴插补时长字段。
2. **机床模型边界**：`machine-models.js` 的注册项目前只绑定 `mill` 或 `turn`；`haas-model.js` 遵循“加载 CAD → 建立运动组 → `sync(state)` → `validateMotion(points)` → `inspect/dispose`”适配器模式。可沿用资产校验、缓存、异步取消、模型切换和释放生命周期，但 Haas 适配器本身只有 XYZ 台面/主轴箱，不能直接承载双转台五轴运动学。
3. **场景运动边界**：`scene.js` 的 `setPosition(point)` 将 XYZ 位置映射到 table/spindle/turret，并同时定位毛坯、刀路和刀尖；`app.js` 的动画循环按 `point.duration` 消费时间。五轴扩展需要把 pose（至少 XYZ + 两个旋转轴）贯穿此边界，不能只在渲染帧中独立转 CAD 部件。
4. **控制器/UI 边界**：`app.js` 的 `loadSystem()`、`defaultModal()`、坐标页、轴标签和回参考流程显式限定 `mill/turn`，当前水印和说明为 FANUC 0iM/0iT。SINUMERIK 应作为独立控制器语义 profile 和五轴设备配置加入，不应伪装成现有 0iM。

## 源码证据与五轴缺口

- `nc.js:7` 平面映射仅有 G17/G18/G19 三个平面；`defaultModal()` 固定三轴控制模态。`wordsOf()` 可以词法读取字母地址，但执行层在 `nc.js:473` 只将 `XYZUVW` 判定为轴地址，`A/B/C` 在 `argumentsMap` 中代表宏参数。程序测试已明确断言 `G0A90X1` 作为“旋转轴”返回诊断（`tests/program.test.mjs`）。
- 轨迹生成在 `nc.js` 中用 3 分量数组计算 `distance()`、补偿、平面变换和刀尖位置。G51/G68/极坐标/镜像是三维线性路径变换，不是刀具姿态或 rotary kinematics。G68 当前还限定 G17。
- `scene.js:buildMill()` 只有 `table/spindle/rotor/doors`，`buildTurn()` 只有 `chuck/turret/doors`；`setPosition()` 的铣削分支是 XYZ 台面/主轴联动，车削分支是 XZ 刀塔联动。没有两个旋转轴父子组、转轴中心或刀尖姿态同步接口。
- `haas-model.js` 的运动校验消费 `point.p` 并仅按 XYZ 映射；Haas `kinematics.json` 标记 `sourceRotor=false`，且坐标配置是三线性轴，不能据此推断 DMU75 架构、旋转轴方向/中心或行程。
- UI 及状态层仍硬编码三轴/两轴：`loadSystem()` 选取 XYZ 或 XZ，回参考 `referenced` 固定三元素；手动 JOG、坐标显示、机器限制和刀具位置均没有 rotary-axis state。
- 去料高度场/车削轮廓使用刀尖点和三种简化刀型；没有按实际倾斜刀轴构造扫掠体/刀具接触包络，也没有五轴碰撞检查。

## 建议的接口契约

将五轴状态作为新增字段接入同一轨迹，不破坏旧控制器三轴路径：

```js
{
  p: [x, y, z],                 // 工件坐标中的刀尖或 TCP 点，单位 mm
  rotary: { a: angleA, b: angleB }, // 角度单位及轴命名由 DMU75 配置明确规定
  toolAxis: [i, j, k],          // 单位向量；由控制器语义或运动学正解得到
  machine: [...],               // 机床轴坐标，包含 XYZ 与两个 rotary 轴
  duration, block, modal, events
}
```

建议把职责拆成三个有版本的配置/模块：

1. **SINUMERIK 840D sl 方言 profile**：解析语法、模态、刀具/刀补数据、循环及 CYCLE800/TRAORI 等功能。具体语法须用已授权 SinuTrain样例/手册验证；不得仅按 FANUC 同名 G/M 指令猜测等价行为。将 dialect 选择与物理机床模型选择分开。
2. **五轴机床运动学**：建立 DMU75 轴链，给定轴顺序、旋转正方向、轴心、零位、单位、刀长/刀尖基准和工作坐标变换；实现可测试的 `forwardKinematics(axes)`、`inverseKinematics(tcp, toolAxis, seed)`、`validateAxes(axes)`。RTCP/TCP 开启与关闭须走明确控制模态；逆解多解、奇异位形、超限和不可达要形成源行诊断，不能静默夹限或选任意分支。
3. **DMU75 CAD 适配器**：从 `dmg75` 资产确认固定件、床身、转台/摆头、转轴枢轴和刀尖坐标；以嵌套 Three.js Group 表达真实轴链并仅消费运动学输出。`sync(pose)` 同步机床各实体、工件/夹具、刀具、刀路与冷却点；`inspect()` 返回可复核的枢轴/坐标数值；碰撞代理和行程配置保留来源及限制。

如现有 `system` 继续承担 NC 方言和设备分类，会迫使大量既有 `system === 'mill'/'turn'` 判断变成不透明的五轴特例。建议引入显式的 `controllerProfile`（`fanuc-0im`、`fanuc-0it`、`sinumerik-840dsl`）和 `machineKinematics`/`machineModelId`，并为五轴定义独立工作区，而不是将 DMU75 塞进 `mill` 的原始几何构造函数。

## 实施顺序与验收重点

1. 盘点 `dmg75` 资产与 SinuTrain 文档/样例，固定来源哈希、许可证/授权范围、单位、坐标系和可识别轴链；明确 DMU75 具体配置及摆头/转台版本。资产若不足，先报告未知项，不编造轴参数。
2. 以控制器 profile 分离 tokenizer/parser 和共用运动轨迹契约；用已知 SINUMERIK 输入建立数值黄金样例。覆盖直线/圆弧、轴地址、单位、工件偏置、刀具管理、换刀、五轴平面/RTCP/CYCLE800 等经证据确认的指令。
3. 对 DMU75 运动学先做正解基准点/旋转方向测试，再做逆解往返和连续性测试；验证刀尖位置、刀轴向量和摆轴改变下的 TCP 保持。覆盖角度跨界、两支解、奇异附近、轴限位、未知配置和数值容差。
4. 接入多轴执行状态机、NC 逐块/保持/复位/急停、轴回零、手动点动、程序定位和 UI；确认两旋转轴与 XYZ 从同一 pose 更新，单段和停止点不会产生姿态跳变。
5. 扩展切削与碰撞：倾斜刀轴扫掠几何、刀尖包络、工作台/夹具干涉代理、旋转轴运动后的工件坐标及表面连续性；若仅有简化模型，明确标成显示近似。
6. 增加本地自动化测试：词法/语义单元、运动学数值测试、三维模型轴联动浏览器专项、NC 执行 hold/resume/reset、资源异常/释放，以及旧 UI/教学/0iM/0iT 回归。所有验证仅本地运行。

## 未覆盖事项

本次审查没有读取 DMU75 文件资产内容，也没有执行 Siemens 二进制静态分析/反编译；SinuTrain 对外暴露的 API/插件/项目格式、可反编译组件、具体 Siemens 方言指令支持情况均待独立证据。对实际 SINUMERIK 控制器行为、DMU75 轴配置及厂家行程/碰撞精度不作结论。
