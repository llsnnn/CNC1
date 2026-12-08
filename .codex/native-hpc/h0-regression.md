# H0 既有回归与 NC 时间账本

日期：2026-12-07（Asia/Shanghai）；执行者：Codex；运行目录：`D:\CNC1`。

- `python -B -X utf8 .codex/native-hpc/run-h0-regression.py` 运行 28 份现有 Node 测试文件，串行退出 0，254 项通过、0 失败、0 跳过，主进程单调墙钟 25.009 s。通过实际 `desktop.QuietHandler` 启动独立本机服务，CuPy 13.4.1 使用 RTX 3070 Laptop GPU，真实四请求 admission 为 1 接收、3 次 HTTP 429；另有三项受控场景用例，分别核对追赶批边界、429 后 CPU 继续再恢复 CUDA、取消后的迟到响应。原始输出与环境见 `raw/h0-regression-20261207T091250883191Z/node.tap` 和 `run.json`。
- `BO_CNC_OCP_PYTHON` 实际指向 `E:\Python3\python.exe`，复用项目已安装 `tools/cad_converter/vendor/cadquery_ocp-7.9.3.1.1.dist-info`。四种刀具的扫掠和剩余体都各为一个有效实体，闭式体积与 OCP 最大绝对差约 `1.1e-11 mm³`。0.25 mm 档四类直槽最大体素体积误差 2.1540%，抽查槽壁及端盖最大边缘误差 0.105837 mm；四刀型三分辨率共 12 组的解析包络中心过切和漏切数均为零。边缘指标来自既有测试剖面，数据不表示全表面 Hausdorff 界。
- T7 旧 JS/CuPy 专项测试只包含 AP238 `id113080` 的既有 576 段冻结工况。0.5 mm 去除 73,487 个体素，两后端占用逐块相同，旧测试遍历所得 SHA-256 `03e61d26494c0f8187ed4d6f0b0976caa2eac2670285e357b0ec713fe9f5eed2`。在回归同一次计算观察到 JS 641.206 ms、CuPy + HTTP + JS 提交 351.410 ms；此单次观察含并行验证负载，正式重复计时见 H0 专项基准。历史不同源码快照曾记录 73,488，本轮用现场两后端一致性与固定输入作为对照。
- `node --max-old-space-size=4096 .codex/native-hpc/measure-h0-nc.mjs` 读取完整 `demo/DMU75_IMPELLER_FULL_SIM.MPF` 及对应 v4 工作区，验证程序文本、DMU75 注册机型运动学、工作坐标、已登记刀具、预成形毛坯配置。原样经生产 `interpretSinumerik` 处理得到 287,765 点（含初始锚点）、287,764 个时钟段，M30 在源行 290,255，五次换刀。解释阶段墙钟 10,886.537 ms，100% 倍率名义时间 14,236.512755 s，其中快进 1,128.988660 s、进给 13,107.524096 s。`id113080` 全工步为 3,103 段、161.466258 s，其中 3,052 段、154.671450 s 满足去料入段条件，与 576 段 T7 工况范围不同。
- 完整 NC 时间账本 `raw/h0-nc-2026-12-07T09-16-05-760Z/nominal-segments.csv.gz` 记录每段源行、AP238 工步、时长、切削资格与换刀。`report.json` 记录 SHA-256、坐标、毛坯和刀表。独立解压逐行复算 `start + duration == end` 并校验段号、块号、末端时间和去表头数据 SHA-256，证据 `ledger-verification.log`。账本来自解释器的 `duration`，排除回参考点、换刀机构动画、挂起等待、去料、运行时碰撞、网络、网格和最终排空，不能用解析墙钟计算完整加工 R。

准备失败记录：初版验证脚本误用了 Python 3.11 起提供的 `hashlib.file_digest`，当前 Python 3.10 退出 1。改用 `hashlib.sha256` 并先冻结输入再启动服务，随后实际全量测试退出 0。现有生产源码、Node/OCP 测试断言与用户配置均原样保留。
