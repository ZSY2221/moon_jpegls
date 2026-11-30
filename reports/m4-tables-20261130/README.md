# C.4 无帧表规范流验收

| 证据 | 覆盖 |
| --- | --- |
| [C.4 逐条结果](table-streams.json) | 10 条正例、13 条反例，Native、JS、Wasm GC 分块读取。Native 编码 9 个固定向量，另有只用于验证 APPn/COM 读取的向量。固定 CharLS 从五条候选码流提取表字节。 |
| [旧能力回归](regressions.json) | Annex E 12 条本机 HP 参考、388 组 M2、三后端核心、Worker、TypeScript、浏览器 SDK。对应 CI 另跑完整 640 组 NEAR。 |
| [Mooncakes 发布](mooncakes-publication.json) | 0.4.0 正式发布、归档哈希、匿名查询和三后端全新在线消费。 |

[规范与复跑](../../docs/TABLE_STREAM_RESULTS.md) · [API](../../docs/API.md) · [PR #8](https://github.com/ZSY2221/moon_jpegls/pull/8)
