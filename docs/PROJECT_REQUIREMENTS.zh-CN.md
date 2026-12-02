# MoonJLS 原始要求与验收矩阵

0.11.0 新增用户多分量文件、公共扫描规划和实测比较。其 2–4 平面浏览器范围以及仓库外 v2 恢复另有固定验收，归属后来新增的应用能力。[本版能力和验收](../reports/user-planes-20261202/README.md)

最初申报希望保留高位深整数、分块处理数据，并让 MoonBit 图像应用能直接调用。T.87 Part 1 的完整编解码和数据格式随后成为工程终点。M0–M5 已在公开应用限额内完成验收，以下记录 0.9.0 的原要求、实际宿主入口和定向证据。[原始提案参考稿](../submission/2026-11/03_ONE_PAGE_PROPOSAL.md) · [申报事实与证据](../submission/2026-11/FACTS_FOR_APPLICANT.md) · [阶段路线](ROADMAP.md) · [0.9.0 验收索引](../reports/host-streaming-20261201/README.md)

| 状态 | 判定依据 |
| --- | --- |
| 已实现并已验收 | 对应入口已运行，并有范围明确的验收收据。 |
| 已实现但缺少相关验收 | 已有源码或可调用入口，所列验收仍待收据确认。 |
| 核心支持但宿主入口缺失 | 核心和既有入口可处理，所列宿主版本尚缺入口。 |
| 尚未实现 | 当前没有满足要求的执行路径。 |
| 不属于原要求 | 该项在原申报及 T.87 Part 1 项目范围之外。 |
| 标准本身不允许的组合 | 以明确拒绝为验收结果。 |

## A · 原申报和 Part 1 工程要求

| 原要求 | 来源 | 代码 | 可用入口 | 现有测试与证据 | 本轮结果 | 限制 | 本轮改动 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 高位深无损及近无损整数交换 | 原申报科研数据场景，M0–M2 | [预测模型](../core/model.mbt) · [编码参数](../core/parameters.mbt) | MoonBit 核心、Native RAW/PGM、JS 和 Wasm GC SDK | [M2 388 组](../reports/t87-m2-20261125/synthetic-matrix.md) · [满量程合法 NEAR 640 组](../reports/review-near-20261125/README.md) · [LOLA 全样本](../tests/fixtures/LUNAR_DATA.md) | 沿用已交付验收。本轮新增完整采样恢复见 B。 | P=2–16，NEAR 受生效 MAXVAL 约束。640 组覆盖满量程 8/12/16 位单分量。 | 核心沿用。 | 已实现并已验收 |
| 大图分块消费、逐行重建和严格结束 | 原申报批处理场景，M0 | [编码器](../core/encoder.mbt) · [解码器](../core/decoder.mbt) · [Native](../cmd/moonjls/main.mbt) | Native 管道、SDK 流式会话、Worker | [Native 行交付](../REVIEW_EVIDENCE/native_row_delivery_regression.py) · [严格尾部](../REVIEW_EVIDENCE/native_tail_matrix.py) · [0.8.1 Worker](../reports/080-audit-20261201/README.md) | 常规文件的交错 planar 读取及管道失败回归见 C。 | 严格 EOI 和尾部检查前，交付的重建行是暂定结果。DNL 首扫描可能需要暂存。 | Native 行读取见 C。 | 已实现并已验收 |
| MoonBit 应用集成和高位深适配 | 原申报 MoonImage 场景，M0 | [公开整图 API](../core/image.mbt) · [消费示例](../examples/consumer/) | `Encoder::new`、`Decoder::new`、Gray16 示例 | [12 位整数与有步长 Gray16](../examples/consumer/README.md) · [仓库外在线消费](MOONCAKES_RELEASE.md) | 定向复跑 12 位与 Gray16 示例，分别得到 48 B、60 B，并保持无损。 | Gray16 便利适配持有整幅数据，超过 16 位的重建用宽接口。 | 沿用。 | 已实现并已验收 |
| 多分量、多扫描、逐扫描预置与三种交错 | T.87 Annex B–D，M3-A/B | [扫描模型](../core/model.mbt) · [标记解析](../core/markers.mbt) | `Encoder::new_scans`、`encodePlanarImage`、`inspectStream` | [M3-A 7+7](../reports/t87-m3a-20261125/README.md) · [Annex E 12/12](CONFORMANCE_RESULTS.md) | Native 混合扫描宿主入口见 D。 | 单帧，ILV=0 每扫描一个分量，ILV=1/2 每扫描 2–4 个分量。 | 核心沿用。 | 已实现并已验收 |
| 无映射 Pt 与精确宽输出 | T.87 §4.3.2、C.2.3，Pt 专项 | [编码参数](../core/parameters.mbt) · [解码器](../core/decoder.mbt) | Native `raw32-le/be`、SDK/Worker `Uint32Array` | [Pt、宽输出、采样](POINT_TRANSFORM_RESULTS.md) | 沿用专项验收，本轮 D 覆盖 Native 配置中的 Pt 透传。 | 无映射 Pt=0–15。原始尺度和编码尺度的误差分开记录。 | 核心沿用。 | 已实现并已验收 |
| 内嵌映射、C.4 表流和 C.3 简略图像 | T.87 C.2.4.1.2–3、C.3–4，M4 | [表快照](../core/table_stream.mbt) · [标记解析](../core/markers.mbt) | Native `encode-tables`、`--table-stream`、SDK `tableContext`、Worker 表流字节 | [内嵌与不透明数据](EMBEDDED_MAPPING_RESULTS.md) · [C.3](ABBREVIATED_IMAGE_RESULTS.md) · [C.4](TABLE_STREAM_RESULTS.md) | 沿用已验收证据。D 的宿主透传单列。 | Wt=1 为标量。Wt>1 通过不透明字节接口。映射后的物理误差没有通用 NEAR 界限。 | 核心沿用。 | 已实现并已验收 |
| 重启、延后高度、扩展尺寸与合法标记 | T.87 C.2.2、C.2.4.1.4、C.2.5–6、Annex D，M4 | [DNL 缓存](../core/deferred_height.mbt) · [标记与重启](../core/decoder.mbt) | 核心、Native、SDK、Worker | [几何和标记边界](FRAME_GEOMETRY_RESULTS.md) · [重启](RESTART_INTERVAL_RESULTS.md) · [DNL 压力与诊断](../reports/080-audit-20261201/README.md) | 新的独立完整流证据见 B。 | 未知高度首扫描的回放缓存上限为 32 MiB。应用尺寸与像素上限见范围说明。 | 独立参考、测试和收据。 | 已实现并已验收 |
| T.87 Part 1 项目范围验收 | T.87 §§6–8 及 Annex E，M5 | [核心与桥接](MOONBIT_IMPLEMENTATION_MAP.md) | Native、JS、Wasm GC | [Annex E 12/12](CONFORMANCE_RESULTS.md) · [Part 1 交付](../reports/part1-20261130/) | 新增 E.2-7/8 校准与 DNL/RST 整流组合证据。 | 官方 Annex E 均为 Pt=0。专项和组合按各自的参考范围记录。 | 独立参考、测试和收据。 | 已实现并已验收 |
| 同一扫描使用非零 Pt 和非零映射选择器 | T.87 C.2.3 | [标记解析](../core/markers.mbt) · [编码器](../core/encoder.mbt) | 核心、宿主错误接口 | [Pt 专项负例](POINT_TRANSFORM_RESULTS.md) · [映射范围](EMBEDDED_MAPPING_RESULTS.md) | 沿用相应拒绝语义。 | 指定映射表要求 Pt=0。 | 沿用。 | 标准本身不允许的组合 |
| Part 2、DICOM 或可选 SPIFF 容器支持 | 标准边界与原申报范围 | [支持范围](SCOPE.md) | 标准码流入口 | [标准计划](T87_CONFORMANCE_PLAN.md) | 当前工程目标保持 T.87 Part 1 核心。 | SPIFF 作为推荐可选容器单独跟踪。 | 沿用。 | 不属于原要求 |

## B–G · 本轮工程与公开证据

| 原要求 | 来源 | 代码 | 可用入口 | 现有测试与证据 | 本轮结果 | 限制 | 本轮改动 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B · 完整采样 DNL/RST 流的独立验证 | 本轮要求，T.87 B.4、C.2.5–6、D.3–4 | [独立 Python 参考](../scripts/sampled_restart_reference.py) | [完整流验证脚本](../scripts/verify_sampled_restart_full.py) | [HP A/B/C 归因](../reports/081-evidence-closeout-20261201/README.md) | 四条完整输入在 1、7、4096 B 下三后端 36 次均精确重建。9×19 流覆盖 RST0–RST7 回卷，JS/Wasm GC 编码与独立完整流的 260 B 一致。两条负例被拒。 | Python 参考覆盖单扫描采样 ILV=1、Pt=0。HP 整流仍为 `samples_mismatch`。官方校准使用归档 HP 重建。 | 独立参考、定向门禁和收据，无核心改动。 | 已实现并已验收 |
| C · 可定位的交错 planar 常规文件去掉全输入缓存 | 原申报大图场景，本轮 Native 资源要求 | [定位行读取](../cmd/moonjls/planar_file.mbt) · [CLI 分流](../cmd/moonjls/main.mbt) | `encode-planar ... 常规文件 ... --ilv 1/2` | [0.7.1 历史重排和 RSS 口径](BENCHMARK.md) | 12 项码流匹配冻结 0.8.1。适用的四个无损流由 CharLS 2.4.5 同流核验。保留尺寸拒绝、输入变更及下游中断结果和三档高度 A/B 样本。 | 宿主转换载荷按行宽计，固定宽度下与图像高度无关。ILV=1 为 `(4+b)W`，ILV=2 为 `4WN_s+bW`，`b` 为存储字节数。核心、输出块、进程 RSS 和单次读写成本另计。 | 新增常规文件定位和有界重排行。 | 已实现并已验收 |
| C · 0.9.1 降低常规 planar 定位读取开销 | 本轮性能改进 | [分量预读](../cmd/moonjls/planar_file.mbt) | 原 `encode-planar` 命令 | [0.9.1 实跑](../reports/native-read-ahead-20261201/README.md) | 14 条码流匹配旧版，24 次 A/B 全部匹配码流哈希。最高档耗时缩短约 41% 和 45%。 | 多行预读每分量最多 16 KiB，窗口容量与高度无关。小块及宽行使用单行缓冲。 | 有界分量预读和诊断计数。 | 已实现并已验收 |
| C · 让不可定位的交错 planar 输入也免全输入缓存 | 大图场景的进一步边界 | [暂存和定位复用](../cmd/moonjls/planar_spool.mbt) | `encode-planar ... --ilv 1/2 --input-policy spool` | [码流、故障和资源收据](../reports/overnight-20261201/G1.md) | 常规文件、stdin、FIFO 码流一致。6/24/72 MiB 暂存 RAM 载荷均为 128 KiB。 | 需要显式磁盘预算，接收 EOF 后开始编码。 | 已加入可选入口。 | 已实现并已验收 |
| D · 在 0.8.1 Native CLI 使用通用混合扫描配置 | M3-B/Pt 宿主可达性核对 | [核心多扫描入口](../core/encoder.mbt) · [历史 Native 范围](POINT_TRANSFORM_RESULTS.md) | 0.8.1 的核心和 SDK 可表达混合扫描 | [既有采样 Pt 证据](POINT_TRANSFORM_RESULTS.md) | 冻结 0.8.1 CLI 拒绝 `encode-scans`。下行记录 0.9.0。 | 此行固定用于已交付的 0.8.1 CLI。 | 历史发布保留。 | 核心支持但宿主入口缺失 |
| D · Native 混合扫描配置入口 | 本轮宿主入口要求 | [配置与逐扫描供样](../cmd/moonjls/scan_config.mbt) | `moonjls encode-scans CONFIG.json OUTPUT [CHUNK]`，`moonjls.encode-scans/1` | [采样 Pt 独立矩阵](../scripts/verify_sampled_point_transform.mjs) · [Native 配置收据](../reports/host-streaming-20261201/native-scan-config.json) | Native 编解码各 48/48。混合扫描在 1/7/4096 B 与独立参考码流相同。额外覆盖宽值、实际 SDK 结构、DNL/RST、内嵌 LSE2、外部 C.4 和下游写失败。 | RAW 平面为独立常规文件，精度、表关联、采样组合和资源限制继续由核心校验。 | 新 Native 宿主入口，沿用核心算法。 | 已实现并已验收 |
| E · 有界小文件科研栅格交换 | 原申报科研数据场景，0.8.1 工作台 | [精确预算](../raster/budget.mbt) · [工作台导出](../web/raster-export.mjs) · [独立恢复](../examples/raster-restore/restore.py) | 浏览器小文件，仓库外 Native 恢复示例 | [Lily 公开工作台与仓库外恢复](../reports/080-audit-20261201/README.md) | 沿用已公开实测和归档文件。 | 单分量无符号整数、Pt=0、无映射及特殊 NoData。工作台与恢复示例使用 4 MiB 限额。 | 小文件路径沿用。 | 已实现并已验收 |
| E · 大于小文件上限的独立栅格交换与恢复 | 本轮大栅格验收要求 | [逐行 Native 消费者](../examples/raster-stream/main.mbt) · [Python 宿主](../examples/raster-stream/exchange.py) | `exchange.py encode`、`exchange.py restore` | [协议与范围](RASTER_EXCHANGE.md) · [实跑收据](../reports/host-streaming-20261201/raster-stream.json) | 64 MiB 合成栅格共 33,554,432 个样本。CharLS 与 Native 同流恢复哈希相同，最大整数误差 2、最大物理误差 0.5 count。通过三档内存和失败回滚，省略原图时为 `not_run`。 | 已知高度 P5 PGM 或显式端序 U16 RAW。文件大小、像素、累计磁盘暂存和分块字节分别设限。恢复报告最后交付。 | 新独立样例和定向验收。 | 已实现并已验收 |
| F · 准确的公共工程总览 | 本轮公开说明要求 | [总览](PROJECT_OVERVIEW.zh-CN.md) · [架构](ARCHITECTURE.md) | README、API、工作台、示例与复跑命令 | [既有两分钟指南](REVIEWER_GUIDE.md) | 总览纳入三个原场景、输入输出、内存与数据生命周期、参考和发布边界。 | 候选结果按收据和实际发布状态更新。 | 需求矩阵与项目总览。 | 已实现并已验收 |
| G · 公开交付、CI、网络消费及证据绑定 | 本轮交付要求，现有发布流程 | [CI](../.github/workflows/verification.yml) · [Pages 构建](../web/build.mjs) | PR、main、Pages、Mooncakes | [包和注册表](MOONCAKES_RELEASE.md) · [本轮收据校验](../scripts/verify_host_streaming_evidence.mjs) | 本地实际收据见验收索引。受测、包和交付 SHA 以及公开消费结果见交付 PR。 | 本机构建与公开安装分别记录，归档参考与即时参考分别计数。 | 本轮门禁和定向收据。 | 已实现并已验收（本地收据，公开状态见交付 PR） |

[B · 完整流及校准](../reports/host-streaming-20261201/SAMPLED_RESTART.md) · [C · 定向测试](../reports/host-streaming-20261201/native-positional.json) · [C · 原始 RSS 及转换载荷](../reports/host-streaming-20261201/native-planar-height-rss.json) · [应用限制与标准边界](SCOPE.md)
