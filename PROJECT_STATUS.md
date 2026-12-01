# MoonJLS 工程状态

2026-12-01（Asia/Singapore）。MoonJLS 在公开的应用限额内完成 T.87 Part 1 项目验收。三后端复跑 Annex E 12/12，并补充验证内嵌与外部映射、C.3/C.4、DRI/RST、DNL、LSE4 和标记语法。官方 Annex E 均使用 Pt=0，非零 Pt 单列。ZSY2221 决定项目范围与提交，逐阶段协作和复核记录见交接。[受测源码与证据](docs/CODEX_M3B_HANDOFF.md)

- [当前支持范围](docs/SCOPE.md)和[兼容路线](docs/ROADMAP.md)记录最终 Part 1 目标、现有能力和阶段退出条件。
- [逐条官方结果](docs/CONFORMANCE_RESULTS.md)和[机器可读清单](tests/conformance/manifest.json)区分实际执行与参考能力限制。
- [M3-B PR #2](https://github.com/ZSY2221/moon_jpegls/pull/2) · [Pt PR #3](https://github.com/ZSY2221/moon_jpegls/pull/3) · [映射解码 PR #4](https://github.com/ZSY2221/moon_jpegls/pull/4) · [复审前交付版本](docs/MOONCAKES_RELEASE.md)
- 当前公开版本 ZSY2221/moon_jpegls@0.7.1 已完成三后端全新在线消费。Native 交错大图保存一份 planar 原始输入，大图重排载荷约减半。[PR #12](https://github.com/ZSY2221/moon_jpegls/pull/12) · [本轮基准](docs/BENCHMARK.md) · [交付收据](reports/round2-20261201/delivery.json)
- 历史发布 `ZSY2221/moon_jpegls@0.7.0` 完成三后端全新在线消费。[PR #11](https://github.com/ZSY2221/moon_jpegls/pull/11) · [验收与发布](reports/part1-20261130/)
- 历史 `ZSY2221/moon_jpegls@0.3.0` 已通过三后端的全新在线消费。详见 [PR #7](https://github.com/ZSY2221/moon_jpegls/pull/7) 和[多字节结果](reports/m4-opaque-20261130/)。
- 历史 `ZSY2221/moon_jpegls@0.2.0` 已通过三个后端的全新在线消费。详见 [PR #6](https://github.com/ZSY2221/moon_jpegls/pull/6) 和[发布记录](docs/MOONCAKES_RELEASE.md)。
- 历史 `ZSY2221/moon_jpegls@0.1.0` 已公开发布并完成全新在线消费。受测源码、包 SHA-256、交付提交和评审入口见[本轮 PR #5](https://github.com/ZSY2221/moon_jpegls/pull/5)和[发布记录](docs/MOONCAKES_RELEASE.md)。

## 历史验证

- [M2 精度与预置](reports/t87-m2-20261125/README.md) · [M3-A 非交错多扫描](reports/t87-m3a-20261125/README.md)
- [RC3 验证](reports/rc3/README.md) · [RC2 验证](reports/rc2/README.md) · [rc.1 验证](reports/RELEASE_CHECK.md)
