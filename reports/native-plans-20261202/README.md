# Native 扫描规划与实际候选比较

0.12.0 增加 `moonjls plan-raster-scans REQUEST.json` 与独立工具的 `multiplane.py compare`。Native 和 SDK 用同一个 MoonBit 规划器及同一 JSON 序列化。只规划时读取不超过 16 KiB 的 v2 元数据，已有分量文件路径可暂时不可用。三个用例在 Native、JS、Wasm GC 规范输出一致，另有 13 项非法输入拒绝。[调用命令](../../examples/raster-stream/README.md#compare-scan-candidates) · [三后端记录](plans.json)

串行比较只暂存一次输入。在生成每个实际 JLS 后严格解码、逐样本比对、核对实际 SOS 和计算独立摘要。每次的候选 JLS 与保留赢家都处于私有暂存目录。只有整轮通过后，才按现有两文件事务发布赢家。试验时的候选结果和计时输出到 stdout。

| 数据 | 试编 JLS 字节 | 最小结果的逐分量最大整数误差 | 全轮累计暂存写入 |
| --- | --- | --- | ---: |
| Lily 原始 3 平面，共 95,955 B（含 PGM 头） | 独立 48,953；行交错 58,214；样本交错 58,444；手动混合 49,721 | 2、3、0 | 704,547 B |
| G2 确定性合成 U16LE 三平面，共 67,117,056 B | 独立 26,115,505；行交错 31,130,839；样本交错 31,128,906 | 2、3、0 | 356,851,247 B |

两者的默认独立方案在实际通过的集合中最小。Lily 的四条码流大小、SHA-256、误差及规范重建摘要与浏览器记录一致。两个选中码流用仓库外 0.11.0 依赖构建的 Native 工程及早先公开的 v2 恢复脚本验证。大图的 CharLS 2.4.5 同流解码匹配 33,558,528 个样本，规范重建 SHA-256 为 `eac7a4126d855a3d401cb8b06f6b6fd20b052b190be91dc04e8a43634ebe1cf1`。[Lily](lily.json) · [合成大图](large.json) · [CharLS](large-charls.json) · [跨入口对应](binding.json)

全轮计时在私有 sidecar 校验结束时停止。Lily 和合成输入一次实测分别为 1.044 s 和 16.374 s，文件位于不同宿主文件系统，没有做性能 A/B。Linux 每 10 ms 采样的 Python 比较进程高水位分别为 19,804 和 19,820 KiB，同次 Native 解码子进程为 2,512 和 2,864 KiB。短峰可能漏采。数据与试编产物按行或块暂存，磁盘累计写入包含输入快照、所有试编及最终 sidecar。大图参考解码单独运行，不进入产品 RSS 样本。

Lily 累计配额反例完成第一候选后拒绝第二候选。剩余两项为 `not_run`，最终路径和临时目录均为空。新 host 测试还验证输入变化隔离、并列排序、源复用和计划篡改拒绝。未扩展候选搜索族。[定向测试](../../examples/raster-stream/test_exchange.py)

```sh
python3 examples/raster-stream/verify_native_compare.py \
  --cli /path/to/moonjls --consumer /path/to/moonjls_raster_stream.exe \
  --lily /path/to/lily-planes --large /path/to/large/request.json \
  --directory /new/native-plan-evidence
```

大图可复用 [G2 生成器](../../examples/raster-stream/measure_multiplane.py) 的 4096×2731 档。Lily 的固定提取命令和用户声明标定见 [上一轮说明](../user-planes-20261202/README.md)。
