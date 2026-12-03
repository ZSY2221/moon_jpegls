# MoonJLS 工程状态

0.12.6 的样本交错编解码在常规模式下批量处理向量，v2 独立恢复复用精确整数误差归约。固定大图的完整三候选比较相对 0.12.5 的墙钟与 CPU 配对降幅中位数为 14.39% 和 13.00%，独立恢复的墙钟与 CPU 分别下降 30.63% 和 38.05%。[本版实测](reports/native-interleaved-20261203/README.md)

0.12.5 复用标量常规扫描的上下文索引检查及编码梯度表检查。固定大图相对 0.12.4 的完整比较墙钟与包含 Native 子进程的 CPU 配对降幅中位数为 6.36% 和 6.16%。两种标量布局和全任务单独计时。[验收收据](reports/native-scalar-20261203/README.md)

0.12.4 优化预测邻域传递和 Golomb 读写。相对 0.12.3，固定大图完整比较墙钟和包含 Native 子进程的 CPU 配对降幅中位数为 8.9% 和 8.1%。三个候选码流、配额记账和旧消费者恢复结果一致。[验收收据](reports/native-entropy-20261203/README.md)

0.12.3 优化正 NEAR 校验和 ILV2 向量上下文。固定任务较 0.12.2 的四对实测中，完整墙钟与包含 Native 子进程的 CPU 分别下降 15.6% 与 15.9%（配对降幅中位数）。[验收收据](reports/positive-near-ilv2-20261203/README.md)

0.12.2 的 Native 扫描输出有界批处理和宿主校验优化，使固定 67,117,056 B 任务的完整比较墙钟与全任务 CPU 在四对配对实测中均下降。三个候选、160 MiB、赢家和独立恢复均已核对。[性能收据](reports/native-compare-performance-20261203/README.md)

0.12.1 的 Native v2 比较支持资源预检和分项暂存写量。固定 67,117,056 B 输入在 160 MiB 下完成三个候选与完整验证，累计写入 155,500,007 B，旧消费者重新核验全部样本。[配额实测与恢复](reports/native-resource-proof-20261202/README.md)

0.12.0 把 MoonBit 扫描规划接到 Native v2 请求，并支持有累计暂存配额的实际比较。Lily 和 67,117,056 B 的合成输入都完成试编与独立恢复。[Native 结果](reports/native-plans-20261202/README.md)

0.11.0 工作台可导入用户的 2–4 个整数平面，调用公共 MoonBit 扫描规划器，再实际比较各方案的体积和逐分量误差。旧 v2 消费者可恢复所选 JLS 与 sidecar。[实测和复跑](reports/user-planes-20261202/README.md)

0.10.2 优化工作台编解码 Worker 之间的 JLS 中继。Chrome 实测两种后端均省去 1,538 次整块复制，样本及队列结果一致。[0.10.2 对照](reports/worker-relay-20261202/README.md)

0.10.1 复用同一任务和分量的精确预算结果。小型三分量恢复的受控 A/B 中，预算进程从 15 次减少到 3–5 次，耗时中位数下降 20%–26%。历史全量和大文件数据保留原受测版本。[0.10.1 对照](reports/multiplane-budget-20261202/README.md)

2026-12-02（Asia/Singapore）。MoonJLS 在公开应用限额内完成历史 T.87 Part 1 项目验收。附录 E 和跨功能证据保持各自的受测源码身份。0.10.0 增加 Native 显式 stdin/FIFO 暂存、逐分量精确预算、进程中断后的文件交换恢复，以及浏览器文件输出物理交换。[0.10.0 证据](reports/overnight-20261201/README.md) · [技术说明书](docs/PROJECT_OVERVIEW.zh-CN.md) · [逐项要求](docs/PROJECT_REQUIREMENTS.zh-CN.md)

0.9.2 为 Native 常规 planar 文件合并输出写入。在指定 WSL2 负载的最高档，ILV=1/2 相对 0.9.1 分别缩短约 74% 和 31% 的中位编码耗时。0.9.1 的定位预读以及 0.9.0 的混合扫描、独立大栅格交换和采样 DNL/RST 证据保留固定身份。[0.9.2 定向结果](reports/native-output-batch-20261201/README.md) · [项目技术说明书](docs/PROJECT_OVERVIEW.zh-CN.md) · [原始要求与验收](docs/PROJECT_REQUIREMENTS.zh-CN.md)

- [当前支持范围](docs/SCOPE.md)和[兼容路线](docs/ROADMAP.md)记录最终 Part 1 目标、现有能力和阶段退出条件。
- [逐条官方结果](docs/CONFORMANCE_RESULTS.md)和[机器可读清单](tests/conformance/manifest.json)区分实际执行与参考能力限制。
- [M3-B PR #2](https://github.com/ZSY2221/moon_jpegls/pull/2) · [Pt PR #3](https://github.com/ZSY2221/moon_jpegls/pull/3) · [映射解码 PR #4](https://github.com/ZSY2221/moon_jpegls/pull/4) · [复审前交付版本](docs/MOONCAKES_RELEASE.md)

## 历史发布

- 2026-12-01 · 0.8.1 补齐恢复回滚、SDK 扫描前置校验、实际标记诊断和组合验收。随后从原始 Actions artifact 恢复被截断的 C.4 收据。[0.8.1 验收](reports/080-audit-20261201/README.md) · [证据收尾 PR #15](https://github.com/ZSY2221/moon_jpegls/pull/15)
- 2026-12-01 · 0.8.0 通过三后端全新在线消费。工作台增加精确物理误差预算、栅格 sidecar、C.4 表载入和真实 DNL 阶段。独立工程从实际下载恢复四份 NASA LOLA 与 Lily 结果。[PR #13](https://github.com/ZSY2221/moon_jpegls/pull/13) · [文件交换实测](reports/raster-exchange-20261201/README.md)

- 历史发布 ZSY2221/moon_jpegls@0.7.1 已完成三后端全新在线消费。Native 交错大图保存一份 planar 原始输入，大图重排载荷约减半。[PR #12](https://github.com/ZSY2221/moon_jpegls/pull/12) · [本轮基准](docs/BENCHMARK.md) · [交付收据](reports/round2-20261201/delivery.json)
- 历史发布 `ZSY2221/moon_jpegls@0.7.0` 完成三后端全新在线消费。[PR #11](https://github.com/ZSY2221/moon_jpegls/pull/11) · [验收与发布](reports/part1-20261130/)
- 历史 `ZSY2221/moon_jpegls@0.3.0` 已通过三后端的全新在线消费。详见 [PR #7](https://github.com/ZSY2221/moon_jpegls/pull/7) 和[多字节结果](reports/m4-opaque-20261130/)。
- 历史 `ZSY2221/moon_jpegls@0.2.0` 已通过三个后端的全新在线消费。详见 [PR #6](https://github.com/ZSY2221/moon_jpegls/pull/6) 和[发布记录](docs/MOONCAKES_RELEASE.md)。
- 历史 `ZSY2221/moon_jpegls@0.1.0` 已公开发布并完成全新在线消费。受测源码、包 SHA-256、交付提交和评审入口见[本轮 PR #5](https://github.com/ZSY2221/moon_jpegls/pull/5)和[发布记录](docs/MOONCAKES_RELEASE.md)。

## 历史验证

- [M2 精度与预置](reports/t87-m2-20261125/README.md) · [M3-A 非交错多扫描](reports/t87-m3a-20261125/README.md)
- [RC3 验证](reports/rc3/README.md) · [RC2 验证](reports/rc2/README.md) · [rc.1 验证](reports/RELEASE_CHECK.md)
