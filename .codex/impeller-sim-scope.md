# 叶轮仿真场景子任务

日期：2026-11-19；执行者：Codex（impeller_sim_scope）。工作目录：`D:\CNC1`。

## 已实现

- `scene.js` 的 `makeStock(dimensions, points, options)` 接受 `options.shape='cylinder'`，铣削时 X、Y 须为相同直径；保持现有车削与默认矩形毛坯行为。圆柱沿每一 Y 行按圆形截弦分配 X 顶点，侧壁和底盖沿同一圆周闭合，增量切削仍使用现有高度场。
- `options.sweepOnly=true` 保持毛坯和轨迹显示，跳过 `removeMillSegment` 去料。`inspectMaterialRemoval` 提供 `shape` 和 `sweepOnly`；复位保留圆柱形状。
- `makeTool` 增加 `shape='bull'`，参数 `radius`、`cornerRadius`、`cuttingLength`（mm）；增加 `shape='taper-ball'`，参数 `ballRadius`、`taperAngle`（度）、`cuttingLength`。球头锥刀的球半径与有效切削半径分开。采用 THREE.LatheGeometry 建立圆弧与相切锥面，64 个圆周分段，刃线跟随轮廓。
- `physicalLength` 仍表示相对基准刀的实际刀长差，挂点为 `334 + physicalLength * 2.1`。新刀形抵消整体纵向缩放，圆角、球半径与有效刃长保持真实毫米尺寸。原 flat/ball 几何分支保留。

## 验证证据

- `node --check scene.js`：退出码 0。
- `node .codex/impeller-stock-check.cjs`：退出码 0，Edge 无头浏览器真实加载仿真页面，结果在 `.codex/impeller-stock-check.json`。
  - Ø160×92 毛坯网格 160801 顶点，最大网格间距 0.4 mm，边界 ±80 mm，最大半径 80.0000038581 mm（Float32 精度）。
  - 顶面、侧壁、底盖全部顶点和法向为有限值，底盖法向 Y=-1。
  - 球刀横向扫切 927 个顶点，深度 3 mm；圆周极点重复顶点等高；复位清零并保留圆柱；sweepOnly 跳过去料；原矩形毛坯切削与复位回归通过。
  - 首次验证脚本对 161k 数组展开执行 Math.min 导致测试脚本栈溢出，已改 reduce 后通过；未涉及产品实现错误。
- `node .codex/impeller-tool-check.cjs`：退出码 0，结果在 `.codex/impeller-tool-check.json`。
  - DMU75 CAD 模式，T7 R5/角R2、T9 R4/角R2、T8 球R4/锥3°、T10 球R3/锥3°，分别验证刀长差 0、+25、-10 mm，共 12 组。
  - 刀形解析轮廓最大误差小于 2.54e-7 mm，刀尖最小 Y=0，切削刃长度与参数一致。几何与法向全部有限，主轴挂点间隙全部 0。
  - 原 T1 平底刀、T2 球头刀显示回归通过，页面无未捕获异常。

## 源数据观察

- 源文件为 ZIP 容器，成员 `iso_10303_28.xml`，20,004,398 字节，AP238 XML 命名空间 `urn:oid:1.0.10303.238.1.0.1`。
- basic curve 路径共 34,542 点，原始范围 X[-92.3434080075291,94.3683]、Y[-92.3434080075291,150]、Z[-110.0688,0]；刀轴向量等量，模长约 1，A 范围最大约 101.44°。
- 成品 BREP `id6359`→`id6368` 的 220 个实体 Vertex_point 范围 X[-79.6663583655939,79.75]、Y[-79.6663583655938,79.6663583655938]、Z[-130.148899254,-38.148899254016]；Z 最值证据分别为 `id24934`→`id24935`、`id23903`→`id23904`。
- 毛坯 BREP `id25320` Items=`id25329 id25918` 的 26 个实体 Vertex_point 局部 Z[-91.999999999984,0]；最值证据 `id25584`→`id25585`、`id25545`→`id25546`。圆弧不能仅由顶点包围盒推断完整径向尺寸，装配/工件坐标变换由 stepnc_audit 子任务进一步核对。

## 实际边界

现有去料模型为每个 XY 位置单一 Z 值的 2.5D 高度场，无法完整表达叶轮薄壁、侧面和倒扣。本次没有新增体素引擎。叶轮采用 sweepOnly 后显示五轴刀位与刀形、毛坯，不能以去料结果证明成品叶片几何或碰撞安全。

## 工具与资源

局部检索用 rg/PowerShell，写入用 apply_patch，源 XML 核对用 Python ElementTree/zipfile，语法与浏览器验证使用项目现有 Node/Playwright/Edge。独立验证服务器为 PID 43936、8798 端口；已在验证完成后仅关闭该进程。测试浏览器均通过 finally 关闭。验证前看到的原桌面服务 PID 63416 目前已不在运行，data/server.json 曾由独立服务写为 8798，已向主代理报告以统一处理启动状态。
