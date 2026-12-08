# SinuTrain Workbench 离线 PE 分诊

日期：2026-11-17；执行者：Codex。目标：`D:\Program Files (x86)\Siemens\SinuTrain\SinuTrain Workbench`。依据：本地 `pe-reverse-analyzer` 的 `pe-triage`、`dotnet-analysis`；只读静态检查，未启动、加载、修改或联网访问目标文件。

## 目录概况

递归盘点得到 36 个文件：2 个 EXE、28 个 DLL、3 个 CHM、2 个 XML 和 1 个 CFG；未发现 MSI、JAR、NuGet 包或原始源码文件。30 个 PE 文件均为 x86/PE32。16 个 PE 含 CLR 头，其中 12 个为 IL-only、4 个为 mixed-mode/非 IL-only；其余 14 个是原生 PE。仅依据 PE/CLR 标志和元数据分类，没有推断目标框架版本。

`versions.xml` 声明 SinuTrain Workbench `01.08.00.00`、内部版本 `01.08.00.00.006`。主程序 `sinutrain.exe` 文件/产品版本均为 `01.08.00.00.006`，产品名为 SinuTrain Workbench。Windows Authenticode 检查：两个 EXE 均为有效 Siemens AG 签名，Microsoft `System.Windows.Interactivity.dll` 有有效 Microsoft 签名；其余 27 个 PE 报为未签名。未签名本身不能说明文件异常。

| 组件 | 静态证据 | 与后续分析的关系 |
|---|---|---|
| `sinutrain.exe` | x86 CLR PE；IL-only；导入仅有 `mscoree!_CorExeMain`；Siemens 签名有效；PDB 路径字符串指向 `sinutrainmainwpf` | 主入口托管启动器/应用程序集，优先作为界面入口分析对象。PE 入口导入本身不含 NC 插补实现证据。 |
| `SinuTrainWPF.dll` | x86 CLR PE；IL-only；Siemens 产品版本；WPF 命名与入口 PDB 路径相互印证 | 优先作为 Workbench 主界面业务程序集。 |
| `sitcontroller.dll` | x86 mixed-mode CLR PE；PE 导入含 `CSiTController`、`CSiTMachineDataValidator`、`CSiTImportControllerUtilities`、`CSiTWBMachIdentity` 等接口名；PDB 字符串列出控制器、机器选择/导入、面板命令与设置相关源文件名 | Workbench 的控制器/机器管理候选模块；适合下一阶段做原生静态反汇编和接口/调用关系分析。不能据此认定它含 CNC 轨迹规划器。 |
| `sitwbmachine.dll` | x86 原生 PE；导出 `CSiTWBMachine::{LoadMachine,GetName,GetDescription,GetType,GetTechno,GetId,GetSiTVersion,IsValid}` | 机器描述/机器包对象模型的强候选，可优先逆向其 `LoadMachine` 与输入格式。 |
| `simutilities.dll` | 原生 PE；导出/字符串含 XML 命令接口、共享内存、进程监视/启停、资源解包等通用组件 | 表明 Workbench 与其他组件可能采用 XML/共享内存/子进程通信；需单独追踪接收端，现阶段不推断控制器协议语义。 |
| `sinutraintrace.exe` | x86 CLR PE；IL-only；有效 Siemens 签名；产品名 SinuTrain Trace Tool | 伴随诊断工具，不是优先仿真业务入口。 |

## PE 静态分析证据

使用技能附带的 `pe_analyze.py --deep` 对 `sinutrain.exe`、`sitcontroller.dll`、`sitwbmachine.dll` 生成了报告，保存为：

- `.codex/sinitrain-sinutrain-exe-analysis.txt`
- `.codex/sinitrain-sitcontroller-analysis.txt`
- `.codex/sinitrain-sitwbmachine-analysis.txt`

主 EXE 的 SHA-256 为 `21a40caf43b4bcf1f681faae1878328e06a86d23e0d2f1d4710d86853f10d85b`，pe_analyze 的导入表也确认仅有 CLR 启动导入；未见传统原生 PE 导入层面的运动学/NC API。`sitcontroller.dll` 导入了 `sitwbmachine.dll`、`simutilities.dll`、`frameapplication.dll` 等，并能从导入符号和嵌入 PDB 路径辨认机器管理、命令、用户机床/模板等子模块。`sitwbmachine.dll` 的导出表直接暴露机器元数据及 `LoadMachine` 接口。PE 工具的熵/壳提示只属于启发式输出；没有据此声称加壳或脱壳。

全目录文件长度、SHA-256、版本资源、架构、CLR 标记、程序集名和 Authenticode 状态均在 `.codex/sinitrain-triage.json`。目录配置中 `versions.xml` 之外，`sinutrain.exe.cfg` 是 `[TRACEDLL] NAME=sitrace.dll`，`sinutrain.xml` 是 Workbench 全局/语言/最近机器状态配置；二者不是 NC 语法描述文件。

## 托管程序集反编译证据

为读取实际托管方法，使用 ILSpy `ilspycmd` 8.2.0.7535 对 8 个核心程序集执行 C# 项目导出，工具位于 `.codex/tools/`，导出位于 `.codex/sinitrain-decompiled/`。覆盖 `sinutrain.exe`、`SinuTrainWPF.dll`、`sitcontroller.dll`、`frameapplication.dll`、`FrameapplicationWPF.dll`、`situtilitiesmanaged.dll`、`sitversioninfo.dll` 和 `sitpanelwpf.dll`。共生成 8 个 `net48` 项目、2357 个文件，约 13.6 MB。`ilspycmd` 11.2.0 的 NuGet tool manifest 安装失败（工具 runner 元数据无效），固定到 8.2.0.7535 后成功；安装和导出只写入本工作区，没有修改 Siemens 安装目录。

反编译代码提供了这些有限的职责证据：

- `SinuTrainWPF/Siemens.SinuTrain.SinuTrainWPF/SiTMachListControlVM.cs:446`：选择机器后发出 `GUI_COMMAND_START`，说明此处是 Workbench 的机器启动命令路由。
- `SinuTrainWPF/Siemens.SinuTrain.SinuTrainWPF/SiTMachSettingsDlgProxy.cs:34`：把控制器提供的 SINUMERIK 版本映射填入机器设置界面。
- `SinuTrainWPF/Siemens.SinuTrain.SinuTrainWPF.Properties.Resources.resx:285`：资源列出 840D sl 4.5 SP6 HF3、4.7 SP1、4.7 SP2 HF1、4.7 SP3 HF1；这只是此 Workbench 构建可见的界面版本项。
- `sitcontroller/Siemens.SinuTrain.SiTController/SiTMCPCommunication.cs:54`：MCP 面板输入经 `ISiTSPService` 接口转发；控制器导出中还出现 XML 命令、共享内存和机器包管理类型。

`sitcontroller.dll`、`frameapplication.dll` 是 mixed-mode C++/CLI。ILSpy 为其生成了大量 `Unsafe`、指针和编译器内部类型包装；例如 `CSiTSPMachineManager`、`CSiTMachineDataValidator` 仍表现为 `NativeCppClass` 壳类型。这些产物可以用于定位类型、字符串和边界，不能视作原始 C++ 源码或可编译的完整实现。对导出的 WPF/托管代码与控制器包装代码检索 `five-axis`、`5-axis`、`RTCP`、`kinematic`、`tool change`、`magazine`、`turret`、`刀库`、`换刀` 均未命中；这是对本次扫描文件及可读字符串的有限负证据，不能证明 Siemens 安装的其他组件没有此功能。

本次提取的是 ILSpy 反编译 C#，并非源代码恢复；没有运行目标、导出内存或尝试绕过保护。14 个原生 PE、4 个 mixed-mode 组件中的原生部分，以及 Workbench 目录之外的 NC 内核/机床仿真运行时未被还原。导出项目没有作为可运行的 SinuTrain 替代品构建或验证。

## 当前边界与建议的下一步

本次只覆盖 `SinuTrain Workbench` 子目录。这个目录没有直接证据表明包含 840D sl 的数值控制内核、轴插补/五轴 RTCP 实现或完整仿真运行时；控制界面把机器对象/命令/进程工具与几何/控制内核分开，是当前文件层面证据所支持的解释。完整安装根目录及随安装交付的机床包、控制器仿真进程和数据格式仍需只读盘点，才能回答哪些资产适合作为 Siemens 语义参考。

下一步应只读盘点 SinuTrain 安装根目录中随附的机床包、控制器仿真进程和运行时组件，核实是否有 DMU 75 或 840D sl 语义可供参考；另可继续对原生 `sitwbmachine.dll` 的 `LoadMachine` 和 `simutilities.dll` 的 XML/共享内存接口做函数级静态分析。不能从当前 Workbench 导出中推断机床运动学、换刀动作或 CNC 插补语义。

## 工具与验证留痕

- 技能文件：`pe-reverse-analyzer/reverse-skills/skills/pe-triage/SKILL.md`、`dotnet-analysis/SKILL.md`。技能要求本地、离线、静态、先留存哈希，不运行目标；本次遵守。
- 运行：`E:\Python3\python.exe D:\CodexData\codex-skills\pe-reverse-analyzer\scripts\pe_analyze.py <目标> --deep --output <.codex 报告>`，三份分析报告退出码均为 0；`dotnet tool install ilspycmd --version 8.2.0.7535 --tool-path .codex\tools` 退出码 0，8 个导出项目目录和 `.csproj` 已核对存在。
- Authenticode、版本资源、文件清单及 SHA-256 由本机 PowerShell/.NET API 读取；PE Machine、Optional Header、CLR 目录、程序集身份及 PE 导入/导出用本地静态解析取得。
- 没有运行用户安装的 Siemens EXE，也没有修改 `D:\Program Files (x86)\Siemens\SinuTrain` 下的文件。反编译源文件及工具缓存仅写入 `D:\CNC1\.codex\`。
