# 内嵌多字节映射表项验收

| 证据 | 覆盖 |
| --- | --- |
| [多字节向量](opaque-mapping.json) | Native、JS、Wasm GC 双向，8 条向量，1/7/4096 B 分块。含 Annex H.4.5、Wt=2/3/255 的表示、续表、NEAR=3、重定义和混合扫描。 |
| [回归与构建](regressions.json) | 受测源码及产物哈希、本机 HP 1.00 的 12 条官方向量、388 组 M2、三后端核心、Worker、TypeScript 及真实 Chrome。CI 另外执行完整 NEAR 矩阵和 Native 流式回归。 |
| [Mooncakes 发布](mooncakes-publication.json) | 正式 0.3.0、归档哈希、匿名查询和从公共注册表全新安装的三后端 API 输出。 |

[支持范围与参考限制](../../docs/EMBEDDED_MAPPING_RESULTS.md) · [API](../../docs/API.md) · [PR #7](https://github.com/ZSY2221/moon_jpegls/pull/7)
