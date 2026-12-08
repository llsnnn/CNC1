# DMG 75 CAD Intake

日期：2026-11-17；执行者：Codex；范围：只读检查 `D:\CNC1\dmg75`。

## 资产盘点

- 目录共 **147** 个文件：145 个 Siemens NX `.prt`（28,435,989 bytes）、1 个 STEP AP214 `.stp`（42,051,591 bytes）、1 个 NX 转换日志 `.log`（82,036 bytes）。
- STEP：`德玛吉-DMU-75mono五轴模型.stp`，SHA-256 `348000ABC88074F031F18C7F7B76E5409C560B5DCEC3FD756805893746FDFE50`。Header 的 STEP 文件名为 `3595117_ASM`，日期 2017-10-17，原始 CAD 系统是 PTC Creo/Pro/ENGINEER。
- 日志显示通过 NX STEP AP214 V2306.3001 转为 UG/NX；包含 145 PRODUCT、178 assembly usage occurrence、94 advanced BREP representation、92 manifold solid BREP。目录里有根 `.prt` 和零件/子装配 `.prt`。

## 五轴运动学线索

- **A 轴有明确文字证据**：STEP 第 64276 行标注 `A-Achse DMU65`，料号 2737664 对应部件名 `CLMP RING - 350*235*55.8 A-A.65`。这是 A 轴相关部件证据，不单独确定旋转轴线或正方向。
- **NC 转台有明确命名**：STEP 第 83748/83751 行包含 `TISCHPLATTE`、`NC-TISCH*DMU65`；第 83906/83915 行为 `TABLE PLATE - DMU65` / `Tischplatte`。
- **直线运动件命名可见**：包含 X/Y 滑鞍、立柱和 X/Y/Z 滑台的 PRT 文件，例如 `2625986_X-SCHLITTEN_DMU65.prt`、`2661346_Y-SCHLITTEN_DMU65.prt`、`2661298_STAENDER_DMU65.prt`、`2697112_SCHLITTEN_X/Y/Z_ASM.prt`。
- 原始 STEP 文本计数：`DMU 65` 221 处、`DMU 75` 2 处、`A-Achse` 1 处、`C-Achse` 0 处。绝大部分 PDM 路径为 `/Produkte/DMC DMU 65-MonoBlock/...`；DMU 75 字样出现在文档类别，部分外罩零件标有 DMU65/75。

## 结论和待核实项

文件名声称 DMU 75 monoBLOCK，但 STEP 内部命名主要指向 **DMU 65 MonoBlock 或 65/75 共用系列资料**。可能是共享系列装配，但当前文字证据不足以断言这是完整 DMU 75。

A 轴转台线索可信；STEP 文本没有显式 C 轴标记。C 轴可能包含在几何中但未命名，不能仅根据“五轴”文件名推定其轴线、转向或中心。A/C 原点与方向、TCP/RTCP、行程限位和安全包络也尚未确认。

建议先在 NX 中检查根装配和 NC 转台子装配，提取 occurrence transforms 及 A/C 基准轴线，再建立五轴模型适配器。不要从文件名或产品宣传规格猜测轴向/行程值。

本次未修改 CAD 或应用源码。完整统计和 SHA-256 见 `.codex/dmg75-intake.json`。
