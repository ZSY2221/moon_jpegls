# MoonJLS 0.8.1 公开验收

2026-12-01 的受测源码与打包源码均为 `dda7d97e8be5c4fe59cd37f24ea5bf07c46cea7c`，交付提交为 `62e75284df727b7688f7bf7f6d0d25847673164d`。两个提交的 Git tree 一致。以下 Pages 结果与交付提交绑定，包消费结果与打包源码绑定。[产品源码](https://github.com/ZSY2221/moon_jpegls/commit/dda7d97e8be5c4fe59cd37f24ea5bf07c46cea7c) · [交付提交](https://github.com/ZSY2221/moon_jpegls/commit/62e75284df727b7688f7bf7f6d0d25847673164d) · [PR #14](https://github.com/ZSY2221/moon_jpegls/pull/14)

| 核对项 | 结果与入口 |
| --- | --- |
| PR 门禁 | 通过。制品 `verification-dda7d97e8be5c4fe59cd37f24ea5bf07c46cea7c`。[运行](https://github.com/ZSY2221/moon_jpegls/actions/runs/46597624531) · [制品](https://github.com/ZSY2221/moon_jpegls/actions/runs/46597624531/artifacts/15462901356) |
| main 验证与 Pages 部署 | 两项通过。制品 `verification-62e75284df727b7688f7bf7f6d0d25847673164d` 和 `github-pages`。[运行](https://github.com/ZSY2221/moon_jpegls/actions/runs/46598299595) · [验证制品](https://github.com/ZSY2221/moon_jpegls/actions/runs/46598299595/artifacts/15463071146) · [Pages 制品](https://github.com/ZSY2221/moon_jpegls/actions/runs/46598299595/artifacts/15462767093) |
| Mooncakes 0.8.1 | 公共包 779,470 B。匿名下载、注册表和发布时间归档的 SHA-256 一致。Native、JS、Wasm GC 均从仓库外在线安装，精确预算、公开恢复 API 与 `RST3 0xD3 @ 33` 探针通过。[元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.8.1) · [ZIP](https://download.mooncakes.io/user/ZSY2221/moon_jpegls/0.8.1.zip) · [发布记录](../../docs/MOONCAKES_RELEASE.md) |
| 线上 Pages | HTTP 逐项校验 24 个资产，Chrome 另观察并比对 20 个实际响应，覆盖 JS 与 Wasm GC。A/B 切换回归见 CI 制品的 `chrome-deployment.json`。页面报告的 `assetBinding.integrity` 为 `not_run`。[工作台](https://zsy2221.github.io/moon_jpegls/web/) · [当前构建信息](https://zsy2221.github.io/moon_jpegls/web/build-info.json) · [固定收据](release-0.8.1.json) |
| Lily 的实际文件 | Chrome 在 1440 px 的 Wasm GC 和 390 px 的 JS 各核验 15,984 个样本。请求 `0.74999999999999 count`，得到 NEAR 2、上界和实测最大值均为 `0.5 count`。独立 Native 消费者恢复 31,968 B RAW，SHA-256 与 sidecar 一致。附原图时最大整数误差为 2，省略时记录 `originalComparison.status: not_run`。[运行与恢复收据](release-0.8.1.json) · [两分钟复演](../../docs/REVIEWER_GUIDE.md) |

[机器可读收据](release-0.8.1.json)是对当时保存的发布、线上 HTTP、Chrome、实际导出与恢复收据的只读摘录。`sourceReceipts` 给出所用原始文件名和 SHA-256。发布时另用 CharLS Wasm 0.10.0 解码相同 Lily JLS，重建哈希与 Native 恢复一致。浏览器导出报告各自的独立参考状态为 `not_run`。表中 Actions 标识和制品摘要已通过 GitHub 核对。Pages 的当前构建链接会随以后部署更新。

## 组合与性能证据

- JS 和 Wasm GC 的 DNL 实流在 32 MiB 缓存阈值内和正好达到阈值时均交付 7,921 行，超 1 B 时返回 `ResourceLimit`。[实跑收据](dnl-capacity.json)
- DNL 与 C.4 的三条原始流在 CharLS 探针中列为 `reference_unsupported`。保持熵字节的头部规范化版本通过 CharLS 索引重建，另用独立表查找核对结果。恢复的 JSON 为原 CI 制品中的 `dnl-c4-reference.json`，3,303 B，SHA-256 `cc1806b495c5b4e4b3416e7665b1bb793d4507974391dbce4027eecff68a8906`。旧仓库文件是其 868 B 前缀。本次从 main 制品取回原字节，再与 PR 制品比对，沿用当时的测试结果。[参考收据](dnl-c4-charls-normalized.json) · [main 制品](https://github.com/ZSY2221/moon_jpegls/actions/runs/46598299595/artifacts/15463071146) · [PR 制品](https://github.com/ZSY2221/moon_jpegls/actions/runs/46597624531/artifacts/15462901356)
- DNL、RST、采样组合的历史收据分别记录直接参考、头部规范化和逐重启区间。历史整流 HP 结果保留为 `samples_mismatch`。本轮另执行三个 HP 对照并收录在独立报告。真实 Chrome Worker 的 C.4 与 DNL 取消、重启和 sink 失败记录在原 Actions 制品 `dnl-c4-chrome.json`。[历史采样与重启收据](dnl-restart-sampling.json) · [本轮 HP 对照](../081-evidence-closeout-20261201/README.md) · [CI 制品](https://github.com/ZSY2221/moon_jpegls/actions/runs/46598299595/artifacts/15463071146)
- Native 大图 ILV=1/2 在 1/7 B 输出块下匹配冻结码流和 CharLS 直接重建，覆盖已输出部分字节后的 sink 失败。[大图路径收据](native-large-staging.json)
- WSL 用原两份冻结 ELF 重测四组 tall/wide RSS。原时序、逻辑缓冲和修正后的进程峰值可分别复核。[基准及复跑](../../docs/BENCHMARK.md#native-planar-encode) · [校验控制](../round2-20261201/rss-controls-20261201.json) · [全部复测样本](../round2-20261201/rss-ab-02-recheck-20261201.json)
