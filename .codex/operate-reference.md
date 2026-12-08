# SINUMERIK 840D sl Operate 面板核对

日期：2026-11-19；执行者：Codex。

本项目中旧的五轴面板沿用了 FANUC 的页签、程序输入条和 EDIT/HANDLE 方式键。这些控件使屏幕所在操作区和机床运行方式看起来是同一层级，也让固定的 F 键失去西门子软键的用途。核对本机西门子帮助后，五轴面板应分为 Operate 显示区、OP 操作键盘与 MCP 机床控制面板。

| 对象 | 依据与应用 |
| --- | --- |
| Operate 显示区 | SinuTrain 帮助 “Screen layout of the machine simulation” 的图②标为 SINUMERIK Operate user interface。截图中的机床区显示运行方式、通道、实际位置和 T/F/S。横向软键位于屏幕底部，纵向软键位于屏幕右侧，按当前区、页面或功能显示键文；不以固定菜单替代两组软键。 |
| OP 操作键盘 | 同一图③是 operator panel。图中标有 MACHINE、PROGRAM、OFFSET、PROGRAM MANAGER、ALARM、MENU SELECT、翻页、光标、SELECT、INSERT 和 INPUT。程序编辑和目录选择是 HMI 操作，不把 EDIT 作为 MCP 运行方式。 |
| MCP 机床控制面板 | 同一图④是 machine control panel with feedrate and spindle override。图中标有 JOG、MDA、AUTO，以及 REF POINT、REPOS、SINGLE BLOCK、RESET、CYCLE STOP/START、轴选择、方向和倍率。运行方式和实际运动由 MCP 控件处理，页面导航本身不启动 NC。 |
| JOG、回参考点与 MDA | 《基础部分》词汇表第 608 页：JOG 以方向键点动轴，并包括回参考点及重新定位等功能；MDA 接受一段或多段独立于主程序的程序段，并以 NC 启动键执行。回参考点是 JOG 相关功能；输入 MDA 和启动 MDA 分开。 |
| AUTO 与编辑 | 《基础部分》第 53 页的首个程序示例将新建、编辑、选择、激活单段与启动列作独立步骤，并指定查阅适用于现有操作界面的操作手册。Workbench 帮助也把程序管理器中的选择和 “Open” 分开描述。独立的程序目录、编辑动作和 AUTO 的待执行程序不应隐式互相替换。 |
| PC 键盘 | 本机帮助 “Control via the keyboard” 规定 F1–F8 对应 8 个水平软键，Shift + F1–F8 对应 8 个垂直软键。这是 PC 键盘映射；原厂示例图的面板软键标签按当前功能变化。 |

资料与证据：

- 本机 Siemens SinuTrain Workbench 英文帮助：`D:\Program Files (x86)\Siemens\SinuTrain\SinuTrain Workbench\doc\eng\sinutrain.chm`。可复核其中的 [Overview](operate-chm/20304543371/sinu_overview.htm)、[布局](operate-chm/20304543371/20815443979.htm)、[快捷键](operate-chm/20304543371/20353035659.htm) 和[原厂界面示例图](operate-chm/images/102465428235_DV_resource.Stream@PNG-en-US.png)；`operate-chm/` 为原帮助包的本地提取目录。
- [SINUMERIK 840D sl / 828D《基础部分》编程手册](../SINUMERIK_840D_sl_828D基础部分_编程手册.pdf)，西门子，03/2010，6FC5398-1BP20-1RA0。第 51、57 页另核实铣削刀具调用 `T="名称"`、`M6` 与 `D1` 的语义。以上均为印刷页码，PDF 阅读器页序加 2；编程手册不承担操作面板或软键版式的证据。

原厂帮助截图来自通用 SinuTrain 840D sl 4.8 SP1 车削演示，可用来核对 Operate 分区、控件类别与操作关系。DMU 75 monoBLOCK 的实际 OEM 面板型号、可编程按键、选件和 PLC 配置未得到机床制造商资料或实机验证，仿真以通用 SINUMERIK 840D sl Operate 操作为目标。

## 2026-11-25 附图与数据输入面板

日期：2026-11-25；执行者：Codex。

- 用户附图 `D:\temp\codex-clipboard-7f8e5016-4c28-4f10-b8e8-969b792a88f2.png` 显示屏幕下方的 OP/字母数字键盘，以及操作台左侧纵向布置的电气按钮和进给、快移、主轴倍率旋钮。本轮采用“左侧电气与倍率竖栏、右侧 OP 与 NC 键盘”的分区作为视觉参照。附图仅支持可见布局判断，不证明 DMU 75 的 OEM 面板型号、PLC 联锁或旋钮档位。
- NC 字母数字屏幕键盘是本项目的仿真增强。点击按键将字符写入当前聚焦的 MDA 或 MPF 编辑框；`INPUT` 在光标处插入换行，不调用 NC 启动；`INSERT` 在插入/覆盖输入间切换，覆盖仅作用于当前行且保留换行；方向键、HOME、END、BS、DEL 按文本光标/选区操作。这些是当前仿真实现行为，不是 Siemens SinuTrain 帮助或编程手册对实体键盘功能的证明。
- `JOG` 支持按住连续点动或按所选仿真增量点动；`HANDLE` 的虚拟手轮按钮每次调用一次仿真增量移动。手册可证明 JOG 的方向键点动语义；连续按住速率、虚拟手轮步进及增量档位均属于项目仿真设定。
- 当前倍率输入按仿真范围限制：进给 0–200%（步距 5%）、快移 0–100%（步距 25%）、主轴 50–150%（步距 10%）。范围、步距和界面上的旋钮式视觉均是本项目配置，不能据附图或通用帮助推定为 DMU 75 实机档位。

本轮实现依据：`operate-keys.js` 定义左侧电气/倍率竖栏、右侧 OP 与键盘和仿真范围；`operate-panel.js` 实现输入目标、换行/覆盖/光标操作及 JOG/HANDLE 动作。帮助依据仍限于上文列出的 SinuTrain 通用布局与 PC 键盘映射。未取得 DMU 75 OEM 电气图、MCP 接线/PLC 说明或对应实机面板配置资料。
