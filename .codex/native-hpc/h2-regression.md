# H2 事务边界及最终回归

日期 2026-12-07（Asia/Shanghai）。执行者 Codex。工作目录 `D:\CNC1`。

- `python -B -X utf8 .codex/native-hpc/check-h2-block-boundaries.py` 在实际 pybind11 CUDA Release 扩展上运行。RTX 3070 Laptop GPU 和原生 CPU 各通过四组，覆盖边长 16 和 32 的单个块角点及相邻八块角点。九个重叠姿态分别精确去除 1 和 8 个体素，保留一个对照体素。预备事务对占用查询和快照不可见，丢弃和版本冲突均不改变版本。单个角点使八个邻块变脏，提交答复可幂等重读。工作线程准备和恢复、快照还原、恢复后拒绝旧事务、重复扫掠零去除均通过。报告见 `raw/h2-block-boundaries.jsonl`。
- `python -B -X utf8 .codex/native-hpc/run-h0-regression.py` 在原生前端最终发布修复后重新运行 28 份现有 Node 测试，串行退出 0，254 项通过，0 失败，0 跳过，主进程耗时 20.801 s。独立生产 HTTP 服务探测到真实 RTX 3070 Laptop GPU、CuPy 13.4.1 和现有 OCP 7.9.3.1.1。测试 42 完成四种直槽 OCCT 实体差集。现有 CUDA 并发测试 1 个接收、3 个延期，0.5 mm 的 576 段 T7 继续得到 73,487 个去料体素和原遍历哈希 `03e61d26494c0f8187ed4d6f0b0976caa2eac2670285e357b0ec713fe9f5eed2`。原始证据 `raw/h0-regression-20261207T093637813671Z/node.tap`、`run.json` 和 `raw/h2-final-regression-console.log`。
- 静态复查确认，准备阶段仅使用提交前的常驻占用计算暂存掩码，提交核函数的完成事件先于宿主版本和计数更新。提交核函数可能部分执行时，CUDA 实例被标记为不可用，服务撤销该材料标识。前端从最近确认的镜像继续，后续原生初始化也从该镜像装载。该错误分支完成代码复查，真实显存耗尽与设备丢失尚未复现。
- `E:\Python3\python.exe -B -X utf8 .codex/native-hpc/check-native-http.py` 以实际 CUDA 建立四个原生材料实例，第五个请求得到真实 HTTP 429，`Retry-After: 1`，删除一份后同一请求成功。随后同一版本与请求的重试逐字节返回第一次提交的 2,432 B 差量，重复使用已撤销身份和乱序请求分别拒绝为 409，已撤销实例的切削返回 404。指定缺失扩展目录时本地主页面仍返回 200，并正确报告原生能力不可用。 [原始 HTTP 结果](raw/h2-native-http-final.json)
