# 五轴坐标变换本机证据

日期：2026-11-21；执行者：Codex。

本机只读核验根：`C:\Program Files (x86)\Siemens\SinuTrain\SINUMERIK CNC-SW 840D sl 4.95 HF1\vncksl`。`versions.xml` 列 `vncksl` 组件版本 `138.03.04`。`siemens\sinumerik\cycles\s_cycles\versions_tc.xml` 列 `CYCLE800.SPF`，默认版本 `04.95.00.00`，日期 `2021-07-06`。`siemens\sinumerik\cycles\cyc\tcycles.txt` 第 21774 行是 16 参数签名；第 22534–22586 行可核对旋转模式与次序。英文随装编程手册 PDF 页 662–674、1092–1095用于交叉核对刀尖、轴向量和循环参数。项目目录中的基础编程手册 PDF 页 54、438、534、578用于核对基本用途。

| 本机相对路径 | 字节 | SHA-256 |
| --- | ---: | --- |
| `vncksl.exe` | 26821120 | `88c181f538a976c10bf5c77c4f748476e028dffdd5c9322f75db4bcd65de2a9d` |
| `libeesfs.dll` | 201056 | `071ca223a685427103a3e5b1aa3cb83cceed68392e03fee7e9bac4d8d943a5ef` |
| `cclib\ccsim.dll` | 48128 | `4235965fa868f2564bae895fd82b71a7ffb6b1cd67906425ba95a219085dedae` |
| `siemens\sinumerik\cycles\cyc\tcycles.txt` | 1081240 | `ac8c59ce31e413b38a9e269345af3e811819fdcf1230bee052f109a73356e7a3` |
| `siemens\sinumerik\cycles\cyc\tcycles.bin` | 166319 | `e0229bab97db7e80d84d8a03ba695231d1a670ad3ac91b661723f6c50cfc17df` |

三份主程序/库的 PE 头均为 `Machine=0x14c`、`Magic=0x10b`、`CLR=0`，即原生 x86。此次对 NCK 做了原生文件分类与标识核验，未恢复 NCK 源码，也未执行或链接其二进制。Cycles 包中已有可读文本，核对了签名与可映射模式；没有将安装目录代码带入项目。尚未取得该实机的倾斜数据组或独立的 NCK 轨迹输出。

实际几何数据来自 `assets/machines/dmg75/assembly.json`：项目 XYZ 下的台盘中心为零，外侧 A 枢轴相对台盘中心为 `[-15,70,70] mm`，内侧 C 枢轴为 `[0,0,0] mm`。以毛坯顶面为 Z0 时，二者 Z 都减去毛坯高度。使用旧的独立后置结果、当前浏览器装配矩阵和处于加工状态的实体刀尖作为三类项目内数值核对；不能代替与厂家机床数据的逐项校准。
