# 数字孪生开发 Agent 使用说明

日期：2026-12-07；整理者：Codex。

这是本项目后续开发的可复用 Agent 包。主入口是 [AGENT.md](AGENT.md)，它规定开发目标、源码核对方式、接口约束、阶段流程和验收；细节按需读取引用文档。

在 Codex 后续会话中直接发送：

```text
以 D:\CNC1 为工作目录，先完整读取 D:\CNC1\agents\cnc-digital-twin\AGENT.md，
按其中规定及相关 references 执行以下任务：
梳理现有材料去除内核的替换边界，给出超实时计算的接口和基准，
核对当前代码后实施第一阶段；保留现有 CNC 操作、机型、用户数据和恢复能力。
```

若只需要方案，将最后一句换成“本轮仅输出方案、接口和验收契约，先不改运行代码”。若直接重写，说明要完成的阶段、精度和代表工况，Agent 会核对当前源码再执行。

其他可直接使用的任务：

```text
以 D:\CNC1 为工作目录，先读取 D:\CNC1\agents\cnc-digital-twin\AGENT.md，审计 DMU75 的连续碰撞检测，
明确哪些部件和运动已覆盖，补齐全机 CCD 的实现计划和独立几何基准。
```

```text
以 D:\CNC1 为工作目录，先读取 D:\CNC1\agents\cnc-digital-twin\AGENT.md，为材料内核设计切前啮合查询接口，
规划切削力—工件变形—误差补偿链，列出必须采集和标定的数据。
```

本项目额外提供 [.cursor/agents/cnc-digital-twin.md](../../.cursor/agents/cnc-digital-twin.md)，采用本机 `create-subagent` 技能规定的项目 Agent 格式。它只是注册入口，完整指令仍在本包中。**本轮没有验证任何客户端自动发现/菜单注册行为；Codex 使用上面的显式读取指令即可，不依赖该格式自动加载。**

| 文件 | 内容 |
| --- | --- |
| [AGENT.md](AGENT.md) | 可复用开发指令；唯一维护的完整主提示词 |
| [架构与开发逻辑](references/architecture.md) | 整套程序的层次、主执行链、开发重点和修改路由 |
| [现有接口](references/interfaces.md) | 当前真实入口、数据结构、时间/坐标和恢复契约 |
| [材料去除](references/material-removal.md) | 三种材料表示、CPU/GPU、二进制协议、取消和恢复 |
| [运动学与碰撞](references/collision-and-kinematics.md) | 坐标、运动学、碰撞范围和连续性边界 |
| [预测平台路线](references/predictive-platform.md) | 力/变形/补偿方法、拟议接口、数据需求和阶段依赖 |
| [依据与验收](references/evidence-and-validation.md) | 手册、官方生态、测试命令、精度/性能报告要求 |
| [源码快照索引](source-manifest.json) | 审计时源文件 SHA-256、符号位置；便于后续检查漂移 |

本包描述当前独立 JavaScript/Three.js/PySide6 程序，不是原 C++ 工程的恢复稿。本轮仅建立 Agent 和知识文档；超实时、全机连续碰撞、力预测、变形预测和实机补偿仍需依照阶段计划开发及验证。文档验证记录见 [本轮 testing.md](../../.codex/agent-20261207/testing.md)。
