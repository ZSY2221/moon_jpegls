# 标记预算与内嵌 Wt=1 映射编码

| 证据 | 结果 |
| --- | --- |
| [标记预算](marker-budget.json) | 64 B 预算下，旧版记录 1,004 个标记并完成 1,000 段的合法测试输入。新版在追加超预算记录前返回 ResourceLimit。分别记录核心载荷和进程 RSS。 |
| [逐条映射结果](mapping.json) | 三后端各 8 条编码、8 条解码向量及 13 条解码反例。四条编码向量另由实时 CharLS 核对索引重建。 |
| [现有能力回归](regressions.json) | 活动 HP 1.00 比对全部 12 条官方向量，保存 36 组双向结果。388 组 M2 完整矩阵和其他 CI 门禁通过。 |
| [正式包证据](mooncakes-publication.json) | `ZSY2221/moon_jpegls@0.2.0` 的归档、匿名查询、全新在线消费与三后端输出。 |

[范围与参考限制](../../docs/EMBEDDED_MAPPING_RESULTS.md) · [源码与部署对应](../../docs/MOONCAKES_RELEASE.md)
