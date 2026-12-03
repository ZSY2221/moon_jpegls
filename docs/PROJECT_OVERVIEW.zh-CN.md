# MoonJLS 项目总览

MoonJLS 是用纯 MoonBit 实现的 JPEG-LS 编解码引擎，用于高精度无符号整数图像的无损或有界近无损交换。同一份核心编译为 Native、JS 和 Wasm GC，由命令行、SDK、Worker 和浏览器工作台调用。标准目标是 ITU-T T.87 / ISO/IEC 14495-1 JPEG-LS Part 1 的编解码和数据格式能力。M0–M5 已在公开应用限额内完成项目验收。[支持范围](SCOPE.md) · [原始要求与验收](PROJECT_REQUIREMENTS.zh-CN.md)

## 最初要解决的问题

月面高程图的一个整数样本对应一个测量值。转成 8 位预览后，地形还看得见，原来的样本无法从预览恢复。最初申报围绕三个实际场景，先做 8、12、16 位单分量、单扫描的灰度编解码。

1. **保存科研数据。** 把 16 位月面高程 PGM 压成 JLS，解码后逐样本核对。近无损处理根据整数误差或用户声明的物理误差预算验收。
2. **批量处理大图。** 命令行分块读图并写给下游。下游暂停时等待下一次消费，解码在确认结尾后报告完成。
3. **给 MoonBit 图像应用加上压缩。** 通过 MoonImage `Gray16` 适配示例读写带步长的图像。16 位容器中的 12 位原始值可按 12 位编码。[高位深接口](HIGH_PRECISION_INTERFACES.md) · [MoonBit 和 Gray16 消费示例](../examples/consumer/README.md)

## 现在能做什么

| 入口 | 当前能力 | 证据 |
| --- | --- | --- |
| MoonBit 编解码核心 | `P=2–16`、有效 MAXVAL、合法 NEAR、自定义 LSE1、多扫描、三种 ILV、H/V 采样与边缘 MCU、无映射 Pt。支持 LSE2/LSE3 映射、C.3 和 C.4、DRI/RST、DNL 和 LSE4。 | [标准范围](SCOPE.md) · [三后端符合性结果](CONFORMANCE_RESULTS.md) |
| Native CLI | 灰度 PGM、PPM、分量 PGM 和 RAW 输入。可逐行重建，检查实际扫描结构和严格尾部。常规 planar 文件支持定位读取，stdin/FIFO 可显式暂存到磁盘。v2 请求可单独规划，并由独立工具实际试编候选。 | [CLI API](API.md) · [规划与大图实测](../reports/native-plans-20261202/README.md) |
| JS 与 Wasm GC SDK / Worker | 流式输入、逐行或批量交付、ACK 背压、取消与立即重启。整图便利接口返回完整样本。C.4 表流可交给 Worker，各会话使用相应的表快照。 | [SDK 指南](../sdk/README.md) · [Worker 真实 codec 和 Chrome 验证](../reports/080-audit-20261201/README.md) |
| 浏览器工作台 | 可导入 2–4 个 PGM 或 U16 RAW 平面。MoonBit 生成扫描方案，Worker 串行试编并核验全样本。候选绑定逐分量预览、JLS、v2 sidecar 和报告。单分量 PGM 仍可流式写出。 | [公开工作台](https://zsy2221.github.io/moon_jpegls/web/) · [用户文件和扫描规划](../reports/user-planes-20261202/README.md) · [单分量文件输出](../reports/overnight-20261201/G5.md) |
| 独立交换与恢复 | Native 和 Python 逐行检查样本、分块哈希并使用带配额的磁盘暂存。v2 记录每个分量的标定和摘要。Linux/WSL 可显式记录任务，在进程突然终止后检查或恢复。 | [栅格交换](RASTER_EXCHANGE.md) · [大文件复现与恢复](../examples/raster-stream/README.md) |

普通整图可用无损 `NEAR=0`。对单分量、无映射且 Pt=0 的无符号整数栅格，可按精确十进制比例计算保守的 NEAR。LOLA 固定流的 1,036,800 个样本已完成同流 CharLS 比对。工作台的 Lily 演示使用声明单位 `count`，恢复验收比较 15,984 个样本，最大整数误差 2，物理误差界限 0.5。省略原图的恢复记录 `originalComparison.status = not_run`。[LOLA 数据与出处](../tests/fixtures/LUNAR_DATA.md) · [Lily 公开核验](../reports/080-audit-20261201/README.md)

## 从文件到可核对的结果

| 原场景 | 输入与输出 | 已有验收 |
| --- | --- | --- |
| 保存科研数据 | 16 位原始 PGM → JLS → 重建 PGM 或规范 U16LE。物理预算交换同时交付 sidecar 和验证报告。 | 已固定身份的 NASA 输入用归档标度，其余输入使用用户声明的标度。NASA LOLA、Lily 的固定结果见上述收据。 |
| 批量处理大图 | 常规 RAW 平面文件 → Native `encode-planar` → JLS 文件或标准输出。解码逐行写 RAW/PGM，输出也可接管道。 | 12 项码流与冻结 0.8.1 逐字节相同，4 项适用流由 CharLS 同流逐样本验证，并通过输入增长、截断、改写和输出中断回归。[定向结果](../reports/host-streaming-20261201/native-positional.json) |
| 在 MoonBit 应用中使用 | 六个 12 位整数或带步长的 Gray16 字节 → MoonBit API → JLS → 整数样本或紧凑 Gray16。 | Native、JS、Wasm GC 跑通消费示例。固定版本的在线消费在仓库外另行执行。[示例](../examples/consumer/README.md) · [公开安装](MOONCAKES_RELEASE.md) |

在仓库根目录可用一张 3×2 灰度样例核对 Native 入口。

```sh
printf 'P5\n3 2\n255\n\000\177\377\001\052\020' |
  moon run --target native cmd/moonjls -- encode-pgm 0 - sample.jls 7
moon run --target native cmd/moonjls -- inspect sample.jls --json
moon run --target native cmd/moonjls -- decode sample.jls sample-rebuilt.pgm pgm
```

已有分量文件时，`moonjls encode-scans CONFIG.json OUTPUT [CHUNK]` 读取 `moonjls.encode-scans/1` 配置。`components` 给出 ID、采样因子、文件和端序，`scans` 声明分量顺序、ILV、NEAR、Pt、预置、重启与映射关联。可选 `deferHeight` 与 `tableStream` 提供 DNL 和 C.4 表上下文。核心校验编码几何和扫描参数。9×7 混合扫描的码流逐字节匹配独立参考，宽值用例保留 65540。[完整配置和命令](API.md#native-mixed-scan-configuration) · [混合扫描收据](../reports/host-streaming-20261201/native-scan-config.json)

科学工作台用「多分量物理交换」导入 Lily 原始三平面或用户文件。可以把一个分量预算改为零，再对照共享扫描与独立、混合扫描的实际文件大小和逐分量误差。选定同次运行的 JLS、sidecar、报告及原图后，可在仓库外用 Native 消费者恢复。[演示步骤](REVIEWER_GUIDE.md) · [独立恢复命令](../examples/raster-stream/README.md)

## 哪些证据对应哪些结论

官方 Annex E 的 12 个用例均使用 Pt=0。固定样例的三后端编码与官方码流一致，历史 HP 1.00 重建逐样本一致。CI 的十个适用用例即时调用 CharLS，E.2-7/8 使用官方码流和归档 HP 哈希。采样 DNL/RST 整流另由经 E.2-7/8 校准的独立 Python 模型核对。已记录的 HP 1.00N 整流结果仍为 `samples_mismatch`。[Annex E](CONFORMANCE_RESULTS.md) · [完整流新验证](../reports/host-streaming-20261201/SAMPLED_RESTART.md) · [HP 对照与归因](../reports/081-evidence-closeout-20261201/README.md)

## 数据何时保留、何时释放

- 核心按扫描保留预测行、统计上下文和需要的表。已知高度可即时交付暂定行。DNL 可能先保存不超过 32 MiB 的首扫描供回放，并在 EOF 或其他严格终止检查完成后确认结果。
- JS/Wasm GC 桥接和 Worker 以输入块、输出事件和 ACK 管理传输。浏览器预览有固定网格上限。完整 Blob 下载、整图 SDK 和 Gray16 便利适配使用各自的整图存储。
- Native 常规文件路径按声明平面偏移定位读取。每分量预读窗口受 16 KiB、`CHUNK` 和整行大小约束。窗口容不下两行时使用一个分量行。整数暂存为 ILV=1 的一条分量行或 ILV=2 的一条交错行。stdin/FIFO 启用 `--input-policy spool` 时先验证完整输入，再复用定位路径。6、24、72 MiB 三档的暂存内存载荷均为 128 KiB，磁盘按实际原始大小计费。默认顺序路径仍可保留完整输入。[Native 暂存证据](../reports/overnight-20261201/G1.md)
- 0.9.0 的单行定位读取保留了约 2.4 MiB 的峰值 RSS。0.9.1 在同一固定宽度的三档测试中将逻辑转换容量提高至 50/54 KiB，观测峰值 RSS 为 2,464–2,540 KiB，最高档的中位耗时较 0.9.0 缩短约 41% 和 45%。[0.9.0 历史 RSS](../reports/host-streaming-20261201/native-planar-height-rss.json) · [0.9.1 对照](../reports/native-read-ahead-20261201/ab.json)
- 0.9.2 在多行定位窗口使用至多 64 KiB 的独立输出缓冲。首个图像行及窗口边界刷新，输入校验完成后才写出 EOI，最终刷新结束后报告成功。相同 WSL2 最高档的写入次数降到 514，ILV=1/2 中位耗时比公开 0.9.1 缩短约 74% 和 31%。[0.9.2 容量、背压与实测](../reports/native-output-batch-20261201/README.md)
- 大文件交换把规范输入与输出暂存在磁盘，逐行比较并分块哈希。编码时最后交付 sidecar，恢复时最后交付报告。v2 的 67,117,056 B 合成三分量向量由 CharLS 对同流逐样本核对。浏览器物理交换的缓冲上限为 4 MiB，单分量文件输出按 128 MiB 限额使用逐行摘要。[Native 三分量实测](../reports/overnight-20261201/G2.md) · [浏览器流式实测](../reports/overnight-20261201/G5.md)

物理误差交换接受无符号整数、Pt=0、无映射、无特殊 NoData 的输入。v1 为单分量。v2 支持 2–4 分量同宽高、H=V=1、共同 P/MAXVAL，共享扫描取分量预算下限。独立参考的范围和历史未通过的互操作仍随记录保留。进程恢复采用私有暂存文件的身份与 SHA-256 认领，已验证 SIGKILL，断电为 `not_run`。[应用上限](SCOPE.md) · [恢复证据](../reports/overnight-20261201/G4.md)

## 获取与集成

本说明书对应 `ZSY2221/moon_jpegls@0.12.2`。多分量浏览器路径按同一输入快照串行核验至多五个默认候选和一个手动候选。合计源文件、规范 U16 输入、规范重建和每次 JLS 各受 4 MiB 上限约束，期间只保留当前和一个先前结果。Native 实测的 160 MiB 是固定大图完整比较的累计暂存写入配额，恢复仍实际写出 RAW。[Native 性能](../reports/native-compare-performance-20261203/README.md) · [配额验收](../reports/native-resource-proof-20261202/README.md) · [工作台](../reports/user-planes-20261202/README.md) · [Mooncakes 版本记录](MOONCAKES_RELEASE.md)

```sh
moon add ZSY2221/moon_jpegls@0.12.2
```

有界 stdin/FIFO 暂存需要足够的显式磁盘预算。带特殊 NoData、浮点、有符号数、任意采样和其他文件容器属于各自的接口与验收范围。[工程路线](ROADMAP.md) · [要求矩阵](PROJECT_REQUIREMENTS.zh-CN.md)

## 实现、参考与协作

MoonJLS 依据 T.87 实现标准算法。项目自己的工作是纯 MoonBit 编解码状态机，以及围绕它的分块驱动、行交付、背压、错误终态、跨后端桥接和可复验交换。HP、CharLS、官方 Annex E 和独立向量按各自适用范围承担验证。运行时不链接 CharLS。源码采用 BSD-3-Clause，外部实现和样例的出处由仓库注明。[源码地图](MOONBIT_IMPLEMENTATION_MAP.md) · [许可证](../LICENSE) · [第三方说明](../THIRD_PARTY_NOTICES)

ZSY2221 负责场景和标准范围决策、仓库治理及正式发布授权。Codex 与 Antigravity 参与分阶段实现、验证与交付，具体分工和受测证据见公开记录。[AI 辅助开发记录](../submission/2026-11/07_AI_DEVELOPMENT_DISCLOSURE.md) · [工程交接](CODEX_M3B_HANDOFF.md)
