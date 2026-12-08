# DMU 75 五轴操作通道

日期：2026-11-19；执行者：Codex；目录：`D:\CNC1`。

五轴模式使用 SINUMERIK 840D sl 的本地操作界面和 NC 指令子集。三轴铣与车保留原 FANUC 0i 界面。打开 `DMU75_DEMO.MPF` 会自动切到五轴；也可在系统列表直接选「SINUMERIK 840D sl · DMU 75 五轴」，首次进入自动载入此例程。

首次从默认 T1 运行演示时，在面板上按以下顺序操作。

1. 在机床辅助区接通电源，按 RESET 并使能伺服。保持舱门关闭。
2. 按 JOG，再按 REF POINT。选择 X 后按参考方向键「+」，等 X 显示已经回参考点，再依次完成 Y、Z、A、C。这里的「+」是本仿真的配置。
3. 按 MENU SELECT，进「程序管理器」，在 NC 目录中选中 `DMU75_DEMO.MPF`，按「执行」。此时 Machine 显示选中程序，通道进入 AUTO。
4. 按 CYCLE START。六次 M6 依次换到 T2、T3、T4、T5、T6、T1，中间有 XYZAC 联动，结束时 XYZ=(0,0,50)、A=C=0。CYCLE STOP 可以暂时中断加工，再按 CYCLE START 续行。

要试一段临时程序，按 MACHINE 和 MDA，输入 `G91 G1 X5 F120`，换行输入 `G90`，再按 CYCLE START。示例从当前位置沿 X 增量移动 5 mm，结束后恢复绝对编程。执行后编辑框保留原文。再次启动同一缓冲区，X 将从新位置再走 5 mm。

主视图的「主轴与刀尖近景」可透过闭合的舱门观察主轴和台面。工具表 T1–T32 是软件中可用的刀号，实机刀库槽位数仍待厂家资料核实。

- 面板「机床」区显示 X/Y/Z（mm）、A/C（°），可切换 WCS 和 MCS。JOG 先选轴，再按方向键。MDA 和复位保留当前位置。程序内明确指令的 C360 会完整回转。
- 程序可使用 MPF 文件头、分号注释、G0/G1、G90/G91、G54–G57、G70/G71、G700/G710、数值刀号 T 和 M6、主轴和冷却指令。TRAORI/CYCLE800 和未实现的圆弧、循环等指令有源行诊断，不输出猜测轨迹。MDA 并未连接原厂 Siemens NC 内核。
- `node --test tests/sinumerik.test.mjs`：9/9（退出码 0），包括原 CNC 示例、MPF 六刀、旋转轴、整圈、单位、工件偏置、源行诊断。
- `node tests/sinumerik-operator.cjs`（`BO_CNC_URL=http://127.0.0.1:8771/`）：退出码 0。Edge 实测 MPF 自动切五轴、近景与闭门透视、5 个实际值、五轴 REF、A/C JOG、MDA 增量与复位保持、只回 A 轴、切回原三轴；隔离新页面模拟 CAD 读取失败后执行禁用，未捕获页面脚本异常。
